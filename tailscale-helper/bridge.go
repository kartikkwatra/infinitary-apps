package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"strings"
	"sync"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/health"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

// StartConfig holds the per-run parameters delivered over stdin by Infinitary.
// Secrets such as Token never travel on the command line.
type StartConfig struct {
	StateDir    string `json:"stateDir"`
	Hostname    string `json:"hostname"`
	ListenPort  int    `json:"listenPort"`
	ForwardAddr string `json:"forwardAddr"`
	Token       string `json:"token"`
	// ControlURL is optional and intended only for tests against testcontrol.
	ControlURL string `json:"controlUrl,omitempty"`
	// AuthKey is optional and intended only for tests; production sign-in uses AuthURL.
	AuthKey string `json:"authKey,omitempty"`
}

// CallerFacts holds Tailscale peer metadata sent ahead of each forwarded byte stream.
// Infinitary displays this metadata and never uses it to decide admission.
type CallerFacts struct {
	NodeName    string `json:"nodeName,omitempty"`
	DNSName     string `json:"dnsName,omitempty"`
	LoginName   string `json:"loginName,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
	TailscaleIP string `json:"tailscaleIP,omitempty"`
}

// StatusEvent reports the built-in Tailscale device's current state.
type StatusEvent struct {
	Event           string   `json:"event"`
	BackendState    string   `json:"backendState"`
	AuthURL         string   `json:"authUrl,omitempty"`
	Tailnet         string   `json:"tailnet,omitempty"`
	Account         string   `json:"account,omitempty"`
	SelfName        string   `json:"selfName,omitempty"`
	DNSName         string   `json:"dnsName,omitempty"`
	TailscaleIPs    []string `json:"tailscaleIPs,omitempty"`
	KeyExpiry       string   `json:"keyExpiry,omitempty"`
	MagicDNSEnabled bool     `json:"magicDnsEnabled"`
	HTTPSEnabled    bool     `json:"httpsEnabled"`
	CertDomains     []string `json:"certDomains,omitempty"`
	// LoginError is Tailscale's own last sign-in error while this device waits
	// for sign-in with no sign-in link, such as its control service refusing
	// the connection: the only word of why no link came. Tailscale keeps that
	// error after a later attempt brings a link, so a link or Running drops it.
	LoginError string `json:"loginError,omitempty"`
}

type forwardHeader struct {
	Token  string      `json:"token"`
	Caller CallerFacts `json:"caller"`
}

// dialRequest is the first line on the local dial proxy: a dial to Target, or,
// with Listen set, a listen on this device's tailnet port Listen held open
// while the proxy connection stays open, each connection forwarded to
// ForwardAddr on loopback under the same token, as incoming streams are.
// Funnel makes that listen Tailscale's Funnel instead: connections from the
// internet at this device's name, and none from its tailnet.
type dialRequest struct {
	Token       string `json:"token"`
	Target      string `json:"target"`
	Listen      int    `json:"listen,omitempty"`
	Funnel      bool   `json:"funnel,omitempty"`
	ForwardAddr string `json:"forwardAddr,omitempty"`
}

type dialResponse struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	// NotAllowed marks a funnel listen refused because this device's network
	// does not allow Funnel, which only the person can change, on Tailscale's
	// own page (PermissionPage).
	NotAllowed bool `json:"notAllowed,omitempty"`
	// A listen's answer: this device's Tailscale addresses and MagicDNS name, where it listens.
	TailscaleIPs []string `json:"tailscaleIPs,omitempty"`
	DNSName      string   `json:"dnsName,omitempty"`
}

// Bridge runs one tsnet.Server, forwarding incoming Tailscale TCP connections
// to Infinitary's private local channel and serving a token-authenticated local
// loopback dial proxy for outgoing Tailscale connections.
type Bridge struct {
	cfg      StartConfig
	emit     func(any)
	srv      *tsnet.Server
	lc       *local.Client
	dialLn   net.Listener
	tsLn     net.Listener
	ctx      context.Context
	cancel   context.CancelFunc
	wg       sync.WaitGroup
	closeMu  sync.Mutex
	closed   bool
	statusMu sync.Mutex
	lastJSON string
	lastAuth string
	loginErr string
	// funnelTurn holds one token while a funnel listen is open or the saved
	// funnel setting is being cleared. Tailscale saves that setting with the
	// device's state, so a new listen must not overlap an old one's cleanup.
	funnelTurn chan struct{}
}

var errFunnelNotAllowed = errors.New("this Tailscale network does not allow Funnel for this device")

// StartBridge starts tsnet, opens the local dial proxy and optional Tailscale listener,
// and begins watching IPN status updates.
func StartBridge(cfg StartConfig, emit func(any)) (*Bridge, error) {
	if cfg.StateDir == "" {
		return nil, errors.New("stateDir is required")
	}
	if cfg.Hostname == "" {
		return nil, errors.New("hostname is required")
	}
	if cfg.Token == "" {
		return nil, errors.New("token is required")
	}
	if err := os.MkdirAll(cfg.StateDir, 0o700); err != nil {
		return nil, fmt.Errorf("create stateDir: %w", err)
	}
	// Belt-and-suspenders beside the ts_omit_logtail build tag.
	_ = os.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")

	dialLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen dial proxy: %w", err)
	}

	srv := &tsnet.Server{
		Dir:        cfg.StateDir,
		Hostname:   cfg.Hostname,
		ControlURL: cfg.ControlURL,
		AuthKey:    cfg.AuthKey,
		Logf:       func(string, ...any) {},
		UserLogf:   func(string, ...any) {},
	}

	if err := srv.Start(); err != nil {
		_ = dialLn.Close()
		return nil, fmt.Errorf("start tsnet: %w", err)
	}
	lc, err := srv.LocalClient()
	if err != nil {
		_ = srv.Close()
		_ = dialLn.Close()
		return nil, fmt.Errorf("tsnet local client: %w", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	b := &Bridge{
		cfg:    cfg,
		emit:   emit,
		srv:    srv,
		lc:     lc,
		dialLn: dialLn,
		ctx:    ctx,
		cancel: cancel,

		funnelTurn: make(chan struct{}, 1),
	}

	if cfg.ListenPort > 0 && cfg.ForwardAddr != "" {
		tsLn, err := srv.Listen("tcp", fmt.Sprintf(":%d", cfg.ListenPort))
		if err != nil {
			cancel()
			_ = srv.Close()
			_ = dialLn.Close()
			return nil, fmt.Errorf("tsnet listen :%d: %w", cfg.ListenPort, err)
		}
		b.tsLn = tsLn
		b.wg.Add(1)
		go b.acceptTailscale()
	}

	b.wg.Add(2)
	go b.acceptDialProxy()
	go b.watchStatus()

	return b, nil
}

// DialAddr returns the local loopback address of the outgoing Tailscale dial proxy.
func (b *Bridge) DialAddr() string {
	return b.dialLn.Addr().String()
}

// CertPair fetches the PEM-encoded TLS certificate and private key for the given
// MagicDNS domain (or this device's first CertDomain when domain is empty).
func (b *Bridge) CertPair(ctx context.Context, domain string) (string, []byte, []byte, error) {
	target := strings.TrimSpace(domain)
	if target == "" {
		st, err := b.lc.StatusWithoutPeers(ctx)
		if err != nil {
			return "", nil, nil, err
		}
		if len(st.CertDomains) == 0 {
			return "", nil, nil, errors.New("HTTPS certificates are not enabled on this Tailscale network")
		}
		target = st.CertDomains[0]
	}
	certPEM, keyPEM, err := b.lc.CertPair(ctx, target)
	if err != nil {
		return target, nil, nil, err
	}
	return target, certPEM, keyPEM, nil
}

// PermissionPage answers the page of Tailscale's own that allows feature for
// this device's network, or none where it is allowed already. "serve" is the
// feature `tailscale serve` asks about, whose page turns on what a certificate
// needs with one press; "funnel" is the same for `tailscale funnel`.
func (b *Bridge) PermissionPage(ctx context.Context, feature string) (string, error) {
	answer, err := b.lc.QueryFeature(ctx, feature)
	if err != nil {
		return "", err
	}
	if answer.Complete {
		return "", nil
	}
	return answer.URL, nil
}

// Logout signs this device out of its Tailscale network and immediately starts
// interactive login so a fresh sign-in link is emitted without toggling off/on.
//
// Tailscale's Logout deletes the signed-in profile and switches to a new one
// with default prefs, which drops the control server, hostname and
// WantRunning that tsnet set at start. Without restoring them the next login
// goes to Tailscale's default control server under the computer's own name.
func (b *Bridge) Logout(ctx context.Context) error {
	if err := b.lc.Logout(ctx); err != nil {
		return err
	}
	prefs := ipn.NewPrefs()
	prefs.Hostname = b.cfg.Hostname
	prefs.WantRunning = true
	prefs.ControlURL = b.controlURL()
	if err := b.lc.Start(ctx, ipn.Options{UpdatePrefs: prefs}); err != nil {
		return err
	}
	return b.lc.StartLoginInteractive(ctx)
}

// controlURL matches tsnet.Server's choice of control server, which falls
// back to TS_CONTROL_URL when the config names none.
func (b *Bridge) controlURL() string {
	if b.cfg.ControlURL != "" {
		return b.cfg.ControlURL
	}
	return os.Getenv("TS_CONTROL_URL")
}

// Close shuts down listeners and the tsnet server cleanly.
func (b *Bridge) Close() error {
	b.closeMu.Lock()
	if b.closed {
		b.closeMu.Unlock()
		return nil
	}
	b.closed = true
	b.closeMu.Unlock()

	b.cancel()
	if b.tsLn != nil {
		_ = b.tsLn.Close()
	}
	_ = b.dialLn.Close()
	// The cancelled context ends an open funnel listen, whose cleanup needs the
	// server still running to save that Funnel is off.
	select {
	case b.funnelTurn <- struct{}{}:
	case <-time.After(time.Second):
	}
	err := b.srv.Close()
	b.wg.Wait()
	return err
}

func (b *Bridge) acceptTailscale() {
	defer b.wg.Done()
	for {
		conn, err := b.tsLn.Accept()
		if err != nil {
			if b.ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			b.emit(map[string]any{"event": "error", "message": fmt.Sprintf("accept tailscale: %v", err)})
			return
		}
		b.wg.Add(1)
		go func(c net.Conn) {
			defer b.wg.Done()
			b.forwardIncoming(c)
		}(conn)
	}
}

func (b *Bridge) forwardIncoming(tsConn net.Conn) {
	b.forwardTo(tsConn, b.cfg.ForwardAddr, b.lookupCaller(tsConn.RemoteAddr()))
}

func (b *Bridge) forwardTo(tsConn net.Conn, forwardAddr string, caller CallerFacts) {
	defer tsConn.Close()

	dialer := net.Dialer{Timeout: 5 * time.Second}
	localConn, err := dialer.DialContext(b.ctx, "tcp", forwardAddr)
	if err != nil {
		return
	}
	defer localConn.Close()

	hdr, err := json.Marshal(forwardHeader{
		Token:  b.cfg.Token,
		Caller: caller,
	})
	if err != nil {
		return
	}
	hdr = append(hdr, '\n')
	_ = localConn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := localConn.Write(hdr); err != nil {
		return
	}
	_ = localConn.SetWriteDeadline(time.Time{})

	pipeBoth(tsConn, localConn)
}

func (b *Bridge) lookupCaller(addr net.Addr) CallerFacts {
	var facts CallerFacts
	if addr == nil {
		return facts
	}
	raw := addr.String()
	if host, _, err := net.SplitHostPort(raw); err == nil {
		facts.TailscaleIP = host
	} else {
		facts.TailscaleIP = raw
	}
	ctx, cancel := context.WithTimeout(b.ctx, 3*time.Second)
	defer cancel()
	who, err := b.lc.WhoIs(ctx, raw)
	if err != nil || who == nil {
		return facts
	}
	if who.Node != nil {
		if who.Node.ComputedName != "" {
			facts.NodeName = who.Node.ComputedName
		} else if who.Node.Hostinfo.Valid() {
			facts.NodeName = who.Node.Hostinfo.Hostname()
		}
		facts.DNSName = strings.TrimSuffix(who.Node.Name, ".")
	}
	if who.UserProfile != nil {
		facts.LoginName = who.UserProfile.LoginName
		facts.DisplayName = who.UserProfile.DisplayName
	}
	return facts
}

func (b *Bridge) acceptDialProxy() {
	defer b.wg.Done()
	for {
		conn, err := b.dialLn.Accept()
		if err != nil {
			if b.ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return
			}
			return
		}
		b.wg.Add(1)
		go func(c net.Conn) {
			defer b.wg.Done()
			b.handleDialProxy(c)
		}(conn)
	}
}

func (b *Bridge) handleDialProxy(localConn net.Conn) {
	defer localConn.Close()

	_ = localConn.SetReadDeadline(time.Now().Add(5 * time.Second))
	reader := bufio.NewReader(io.LimitReader(localConn, 4096))
	line, err := reader.ReadBytes('\n')
	if err != nil {
		return
	}
	_ = localConn.SetReadDeadline(time.Time{})

	var req dialRequest
	if err := json.Unmarshal(line, &req); err != nil {
		return
	}
	if subtle.ConstantTimeCompare([]byte(req.Token), []byte(b.cfg.Token)) != 1 {
		return
	}
	if req.Listen > 0 {
		b.handleListen(localConn, reader, req)
		return
	}
	if strings.TrimSpace(req.Target) == "" {
		writeDialResponse(localConn, dialResponse{OK: false, Error: "missing target"})
		return
	}

	dialCtx, cancel := context.WithTimeout(b.ctx, 15*time.Second)
	defer cancel()
	tsConn, err := b.srv.Dial(dialCtx, "tcp", req.Target)
	if err != nil {
		writeDialResponse(localConn, dialResponse{OK: false, Error: err.Error()})
		return
	}
	defer tsConn.Close()

	if !writeDialResponse(localConn, dialResponse{OK: true}) {
		return
	}

	// Preserve any bytes already buffered by bufio.Reader after the request line.
	if buffered := reader.Buffered(); buffered > 0 {
		if _, err := io.CopyN(tsConn, reader, int64(buffered)); err != nil {
			return
		}
	}
	pipeBoth(localConn, tsConn)
}

// listenFunnel listens for connections from the internet at this device's name,
// or fails with errFunnelNotAllowed where its network does not allow Funnel.
// The caller holds funnelTurn.
func (b *Bridge) listenFunnel(port int) (net.Listener, error) {
	ctx, cancel := context.WithTimeout(b.ctx, 10*time.Second)
	defer cancel()
	st, err := b.lc.StatusWithoutPeers(ctx)
	if err != nil {
		return nil, err
	}
	// ListenFunnel waits for a running device without a limit.
	if st.BackendState != "Running" || st.Self == nil {
		return nil, errors.New("this device is not on its Tailscale network yet")
	}
	if err := ipn.CheckFunnelAccess(uint16(port), st.Self); err != nil {
		return nil, fmt.Errorf("%w: %v", errFunnelNotAllowed, err)
	}
	// ListenFunnel turns the setting off again at Close only when it turned it
	// on itself, so one left from a helper that was killed goes first.
	if err := b.clearFunnel(ctx); err != nil {
		return nil, err
	}
	return b.srv.ListenFunnel("tcp", fmt.Sprintf(":%d", port), tsnet.FunnelOnly())
}

// clearFunnel turns off every funnel saved with this device's state. The
// caller holds funnelTurn.
func (b *Bridge) clearFunnel(ctx context.Context) error {
	cfg, err := b.lc.GetServeConfig(ctx)
	if err != nil || cfg == nil || len(cfg.AllowFunnel) == 0 {
		return err
	}
	cfg.AllowFunnel = nil
	return b.lc.SetServeConfig(ctx, cfg)
}

// rawFunnelConn answers the stream under the TLS that ListenFunnel would
// answer itself: Infinitary's door answers TLS with its own copy of the
// certificate, as it does on the tailnet.
func rawFunnelConn(conn net.Conn) net.Conn {
	if t, ok := conn.(*tls.Conn); ok {
		return t.NetConn()
	}
	return conn
}

// handleListen listens on this device's tailnet at req.Listen, or on the
// internet with req.Funnel, until the proxy connection that asked closes,
// forwarding each connection to req.ForwardAddr, which must be on loopback, so a
// listen never sends a stream off this computer.
func (b *Bridge) handleListen(localConn net.Conn, reader *bufio.Reader, req dialRequest) {
	host, _, err := net.SplitHostPort(req.ForwardAddr)
	if req.Listen > 65535 || err != nil || !isLoopbackHost(host) {
		writeDialResponse(localConn, dialResponse{OK: false, Error: "listen needs a port and a loopback forwardAddr"})
		return
	}
	var ln net.Listener
	if req.Funnel {
		select {
		case b.funnelTurn <- struct{}{}:
			defer func() { <-b.funnelTurn }()
		case <-b.ctx.Done():
			return
		case <-time.After(5 * time.Second):
			writeDialResponse(localConn, dialResponse{OK: false, Error: "another funnel listen is still open"})
			return
		}
		ln, err = b.listenFunnel(req.Listen)
	} else {
		ln, err = b.srv.Listen("tcp", fmt.Sprintf(":%d", req.Listen))
	}
	if err != nil {
		writeDialResponse(localConn, dialResponse{
			OK:         false,
			Error:      err.Error(),
			NotAllowed: errors.Is(err, errFunnelNotAllowed),
		})
		return
	}
	defer ln.Close()

	resp := dialResponse{OK: true}
	statusCtx, cancel := context.WithTimeout(b.ctx, 5*time.Second)
	if ev, err := b.readStatus(statusCtx, ""); err == nil {
		resp.TailscaleIPs = ev.TailscaleIPs
		resp.DNSName = ev.DNSName
	}
	cancel()
	if !writeDialResponse(localConn, resp) {
		return
	}

	// The listen ends when the asker closes its connection or the bridge stops.
	done := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, reader)
		close(done)
	}()
	go func() {
		select {
		case <-done:
		case <-b.ctx.Done():
		}
		_ = ln.Close()
		_ = localConn.Close()
	}()
	for {
		conn, err := ln.Accept()
		if err != nil {
			<-done
			return
		}
		b.wg.Add(1)
		go func(c net.Conn) {
			defer b.wg.Done()
			if req.Funnel {
				// A funnel connection's peer is Tailscale's relay, never who called.
				b.forwardTo(rawFunnelConn(c), req.ForwardAddr, CallerFacts{})
				return
			}
			b.forwardTo(c, req.ForwardAddr, b.lookupCaller(c.RemoteAddr()))
		}(conn)
	}
}

func isLoopbackHost(host string) bool {
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func writeDialResponse(conn net.Conn, resp dialResponse) bool {
	payload, err := json.Marshal(resp)
	if err != nil {
		return false
	}
	payload = append(payload, '\n')
	_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	_, err = conn.Write(payload)
	_ = conn.SetWriteDeadline(time.Time{})
	return err == nil
}

func pipeBoth(a, b net.Conn) {
	var wg sync.WaitGroup
	wg.Add(2)
	copyHalf := func(dst, src net.Conn) {
		defer wg.Done()
		_, _ = io.Copy(dst, src)
		if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		} else {
			_ = dst.Close()
		}
	}
	go copyHalf(a, b)
	go copyHalf(b, a)
	wg.Wait()
}

func (b *Bridge) watchStatus() {
	defer b.wg.Done()
	funnelCleared := false
	for {
		if b.ctx.Err() != nil {
			return
		}
		watcher, err := b.lc.WatchIPNBus(b.ctx, ipn.NotifyInitialState|ipn.NotifyInitialStatus|ipn.NotifyInitialHealthState)
		if err != nil {
			if b.ctx.Err() != nil {
				return
			}
			select {
			case <-b.ctx.Done():
				return
			case <-time.After(500 * time.Millisecond):
				continue
			}
		}
		for {
			n, err := watcher.Next()
			if err != nil {
				_ = watcher.Close()
				break
			}
			authURL := ""
			if n.BrowseToURL != nil {
				authURL = *n.BrowseToURL
			}
			// Tailscale sends its whole health state on every health change,
			// so a state without the login warning clears the error.
			if n.Health != nil {
				b.statusMu.Lock()
				b.loginErr = loginErrorOf(n.Health)
				b.statusMu.Unlock()
			}
			ev, err := b.readStatus(b.ctx, authURL)
			if err != nil {
				continue
			}
			// A helper that was killed leaves its funnel saved as on. A listen
			// already open cleared it, so a turn that is taken needs nothing.
			if ev.BackendState == "Running" && !funnelCleared {
				select {
				case b.funnelTurn <- struct{}{}:
					ctx, cancel := context.WithTimeout(b.ctx, 5*time.Second)
					funnelCleared = b.clearFunnel(ctx) == nil
					cancel()
					<-b.funnelTurn
				default:
					funnelCleared = true
				}
			}
			b.publishStatus(ev, false)
		}
	}
}

func (b *Bridge) readStatus(ctx context.Context, browseURL string) (StatusEvent, error) {
	st, err := b.lc.StatusWithoutPeers(ctx)
	if err != nil {
		return StatusEvent{}, err
	}
	b.statusMu.Lock()
	if browseURL != "" {
		b.lastAuth = browseURL
	} else if st.AuthURL != "" {
		b.lastAuth = st.AuthURL
	}
	if st.BackendState == "Running" {
		b.lastAuth = ""
	}
	authURL := b.lastAuth
	loginErr := b.loginErr
	if st.BackendState == "Running" || authURL != "" {
		loginErr = ""
	}
	b.statusMu.Unlock()

	ev := StatusEvent{
		Event:        "status",
		BackendState: st.BackendState,
		AuthURL:      authURL,
		LoginError:   loginErr,
		CertDomains:  append([]string(nil), st.CertDomains...),
		HTTPSEnabled: len(st.CertDomains) > 0,
	}
	if st.CurrentTailnet != nil {
		ev.Tailnet = st.CurrentTailnet.Name
		ev.MagicDNSEnabled = st.CurrentTailnet.MagicDNSEnabled
	}
	if st.Self != nil {
		ev.SelfName = st.Self.HostName
		ev.DNSName = strings.TrimSuffix(st.Self.DNSName, ".")
		for _, ip := range st.Self.TailscaleIPs {
			if ip.IsValid() {
				ev.TailscaleIPs = append(ev.TailscaleIPs, formatIP(ip))
			}
		}
		if st.Self.KeyExpiry != nil && !st.Self.KeyExpiry.IsZero() {
			ev.KeyExpiry = st.Self.KeyExpiry.UTC().Format(time.RFC3339)
		}
		if u, ok := st.User[st.Self.UserID]; ok {
			ev.Account = u.LoginName
		}
	}
	if len(ev.TailscaleIPs) == 0 {
		for _, ip := range st.TailscaleIPs {
			if ip.IsValid() {
				ev.TailscaleIPs = append(ev.TailscaleIPs, formatIP(ip))
			}
		}
	}
	return ev, nil
}

// loginErrorOf reads the error behind Tailscale's login-state warning, which
// it raises while logged out once a sign-in attempt failed. A cancelled
// attempt raises the warning with an empty error, which reads as none.
func loginErrorOf(state *health.State) string {
	us, ok := state.Warnings[health.LoginStateWarnable.Code]
	if !ok {
		return ""
	}
	return us.Args[health.ArgError]
}

func formatIP(ip netip.Addr) string {
	return ip.Unmap().String()
}

func (b *Bridge) publishStatus(ev StatusEvent, force bool) {
	encoded, err := json.Marshal(ev)
	if err != nil {
		return
	}
	b.statusMu.Lock()
	same := string(encoded) == b.lastJSON
	if !same || force {
		b.lastJSON = string(encoded)
	}
	b.statusMu.Unlock()
	if !same || force {
		b.emit(ev)
	}
}
