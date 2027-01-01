package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
)

// startTestControl runs a control server that answers every login with a
// sign-in link, as Tailscale's does, so a test signs each device in through
// the same link the person would open.
func startTestControl(t *testing.T) *testcontrol.Server {
	t.Helper()
	derpMap := integration.RunDERPAndSTUN(t, t.Logf, "127.0.0.1")

	ctrl := &testcontrol.Server{
		DERPMap:          derpMap,
		MagicDNSDomain:   "tail-test.ts.net",
		AllNodesSameUser: true,
		RequireAuth:      true,
	}
	ctrl.HTTPTestServer = httptest.NewUnstartedServer(ctrl)
	ctrl.HTTPTestServer.Start()
	t.Cleanup(ctrl.HTTPTestServer.Close)
	return ctrl
}

// waitForRunning completes the sign-in link the bridge shows and waits until
// it is on the tailnet with an address.
func waitForRunning(t *testing.T, ctrl *testcontrol.Server, ch <-chan StatusEvent) StatusEvent {
	t.Helper()
	deadline := time.After(30 * time.Second)
	for {
		select {
		case ev := <-ch:
			if ev.BackendState == "NeedsLogin" && ev.AuthURL != "" && !ctrl.CompleteAuth(ev.AuthURL) {
				t.Fatalf("sign-in link %q is not the test control server's", ev.AuthURL)
			}
			if ev.BackendState == "Running" && len(ev.TailscaleIPs) > 0 {
				return ev
			}
		case <-deadline:
			t.Fatal("timed out waiting for bridge to reach Running with TailscaleIP")
		}
	}
}

func TestBridgeForwardingDialAndTokenAuth(t *testing.T) {
	ctrl := startTestControl(t)
	controlURL := ctrl.HTTPTestServer.URL

	// Private local channel on the home side that receives forwarded Tailscale streams.
	forwardLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen forward channel: %v", err)
	}
	t.Cleanup(func() { _ = forwardLn.Close() })

	const homeToken = "home-secret-token-256-bit"
	const peerToken = "peer-secret-token-256-bit"

	receivedCaller := make(chan forwardHeader, 1)
	var acceptWG sync.WaitGroup
	acceptWG.Add(1)
	go func() {
		defer acceptWG.Done()
		conn, err := forwardLn.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		reader := bufio.NewReader(conn)
		line, err := reader.ReadBytes('\n')
		if err != nil {
			return
		}
		var hdr forwardHeader
		if err := json.Unmarshal(line, &hdr); err != nil {
			return
		}
		receivedCaller <- hdr
		// Echo raw bytes back to verify transparent bidirectional streaming.
		buf := make([]byte, 32)
		n, err := reader.Read(buf)
		if err != nil && err != io.EOF {
			return
		}
		_, _ = conn.Write([]byte("echo:" + string(buf[:n])))
	}()

	homeEvents := make(chan StatusEvent, 32)
	homeBridge, err := StartBridge(StartConfig{
		StateDir:    filepath.Join(t.TempDir(), "home"),
		Hostname:    "infinitary-home",
		ListenPort:  47623,
		ForwardAddr: forwardLn.Addr().String(),
		Token:       homeToken,
		ControlURL:  controlURL,
	}, func(v any) {
		if ev, ok := v.(StatusEvent); ok {
			select {
			case homeEvents <- ev:
			default:
			}
		}
	})
	if err != nil {
		t.Fatalf("start home bridge: %v", err)
	}
	t.Cleanup(func() { _ = homeBridge.Close() })

	peerEvents := make(chan StatusEvent, 32)
	peerBridge, err := StartBridge(StartConfig{
		StateDir:   filepath.Join(t.TempDir(), "peer"),
		Hostname:   "infinitary-work",
		Token:      peerToken,
		ControlURL: controlURL,
	}, func(v any) {
		if ev, ok := v.(StatusEvent); ok {
			select {
			case peerEvents <- ev:
			default:
			}
		}
	})
	if err != nil {
		t.Fatalf("start peer bridge: %v", err)
	}
	t.Cleanup(func() { _ = peerBridge.Close() })

	homeStatus := waitForRunning(t, ctrl, homeEvents)
	_ = waitForRunning(t, ctrl, peerEvents)

	if homeStatus.SelfName != "infinitary-home" {
		t.Fatalf("expected SelfName infinitary-home, got %q", homeStatus.SelfName)
	}

	// 1. Wrong token on local dial proxy must be rejected immediately.
	badConn, err := net.DialTimeout("tcp", peerBridge.DialAddr(), 3*time.Second)
	if err != nil {
		t.Fatalf("dial proxy bad token: %v", err)
	}
	_, _ = badConn.Write([]byte(`{"token":"wrong-token","target":"` + homeStatus.TailscaleIPs[0] + `:47623"}` + "\n"))
	_ = badConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	one := make([]byte, 1)
	if _, err := badConn.Read(one); err == nil {
		t.Fatal("expected dial proxy to close connection on invalid token")
	}
	_ = badConn.Close()

	// 2. Valid token dials home over Tailscale, forwards raw bytes, and delivers caller facts.
	conn, err := net.DialTimeout("tcp", peerBridge.DialAddr(), 5*time.Second)
	if err != nil {
		t.Fatalf("dial proxy: %v", err)
	}
	defer conn.Close()

	reqLine, _ := json.Marshal(dialRequest{
		Token:  peerToken,
		Target: net.JoinHostPort(homeStatus.TailscaleIPs[0], "47623"),
	})
	if _, err := conn.Write(append(reqLine, '\n')); err != nil {
		t.Fatalf("write dial request: %v", err)
	}
	reader := bufio.NewReader(conn)
	respLine, err := reader.ReadBytes('\n')
	if err != nil {
		t.Fatalf("read dial response: %v", err)
	}
	var resp dialResponse
	if err := json.Unmarshal(respLine, &resp); err != nil {
		t.Fatalf("parse dial response: %v", err)
	}
	if !resp.OK {
		t.Fatalf("dial proxy failed: %s", resp.Error)
	}

	if _, err := conn.Write([]byte("hello-tls-bytes")); err != nil {
		t.Fatalf("write payload: %v", err)
	}
	reply := make([]byte, 64)
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	n, err := reader.Read(reply)
	if err != nil && err != io.EOF {
		t.Fatalf("read echo: %v", err)
	}
	if got := string(reply[:n]); got != "echo:hello-tls-bytes" {
		t.Fatalf("unexpected echo payload: %q", got)
	}

	select {
	case hdr := <-receivedCaller:
		if hdr.Token != homeToken {
			t.Fatalf("expected home token %q, got %q", homeToken, hdr.Token)
		}
		if hdr.Caller.TailscaleIP == "" {
			t.Fatal("expected non-empty caller TailscaleIP")
		}
		if !strings.Contains(hdr.Caller.NodeName, "infinitary-work") && !strings.Contains(hdr.Caller.DNSName, "infinitary-work") {
			t.Fatalf("expected caller identity for infinitary-work, got %+v", hdr.Caller)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for forwarded caller header")
	}

	// 3. CertPair reports HTTPS disabled cleanly when the testcontrol tailnet has no CertDomains.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, _, _, err := homeBridge.CertPair(ctx, ""); err == nil {
		t.Fatal("expected CertPair to fail when HTTPS certificates are not enabled")
	} else if !strings.Contains(err.Error(), "HTTPS certificates are not enabled") {
		t.Fatalf("unexpected CertPair error: %v", err)
	}

	// 4. Logout signs out and restarts interactive login on the same control
	// server, so a fresh sign-in link is emitted and signing in again brings
	// the device back under its own name.
	// The status sink drops lines once its buffer is full, so empty it of the
	// lines sent since Running before Logout's lines arrive.
	for len(homeEvents) > 0 {
		<-homeEvents
	}
	logoutCtx, logoutCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer logoutCancel()
	if err := homeBridge.Logout(logoutCtx); err != nil {
		t.Fatalf("Logout failed: %v", err)
	}
	signInAgain := time.After(30 * time.Second)
	for signedOut := false; ; {
		var ev StatusEvent
		select {
		case ev = <-homeEvents:
		case <-signInAgain:
			t.Fatalf("expected a NeedsLogin sign-in link and then Running within 30 s of Logout (saw the link: %v)", signedOut)
		}
		if ev.BackendState == "NeedsLogin" && ev.AuthURL != "" {
			if !strings.HasPrefix(ev.AuthURL, controlURL+"/") {
				t.Fatalf("sign-in link after Logout %q is not on the bridge's control server %s", ev.AuthURL, controlURL)
			}
			signedOut = true
			if !ctrl.CompleteAuth(ev.AuthURL) {
				t.Fatalf("test control server does not know the sign-in link %q", ev.AuthURL)
			}
		}
		if signedOut && ev.BackendState == "Running" && len(ev.TailscaleIPs) > 0 {
			if ev.SelfName != "infinitary-home" {
				t.Fatalf("expected SelfName infinitary-home after signing in again, got %q", ev.SelfName)
			}
			break
		}
	}
	acceptWG.Wait()
}

// localAPI answers a bridge's Tailscale client in place of its own device, whose
// test control server has no feature page to give.
type localAPI func(*http.Request) string

func (api localAPI) RoundTrip(req *http.Request) (*http.Response, error) {
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": {"application/json"}},
		Body:       io.NopCloser(strings.NewReader(api(req))),
		Request:    req,
	}, nil
}

// From the person's ask to be just given an address (docs/browser-door.md, "The
// steps to an address"): the page that allows one is Tailscale's own for this
// device's network, and there is none to open where it is allowed already.
func TestPermissionPage(t *testing.T) {
	const page = "https://login.tailscale.com/f/serve?node=nQ8vJ2kL4mCNTRL"
	for _, tc := range []struct{ name, feature, answer, want string }{
		{"not allowed yet", "serve", `{"Text":"Serve is not enabled on your tailnet.\nTo enable, visit:\n","URL":"` + page + `","ShouldWait":true}`, page},
		{"any device not allowed yet", "funnel", `{"Text":"Funnel is not enabled on your tailnet.\nTo enable, visit:\n","URL":"https://login.tailscale.com/f/funnel?node=nQ8vJ2kL4mCNTRL","ShouldWait":true}`, "https://login.tailscale.com/f/funnel?node=nQ8vJ2kL4mCNTRL"},
		{"allowed already", "serve", `{"Complete":true}`, ""},
		{"allowed already, with a page beside it", "serve", `{"Complete":true,"URL":"` + page + `"}`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var asked string
			b := &Bridge{lc: &local.Client{OmitAuth: true, Transport: localAPI(func(req *http.Request) string {
				asked = req.Method + " " + req.URL.RequestURI()
				return tc.answer
			})}}
			got, err := b.PermissionPage(context.Background(), tc.feature)
			if err != nil {
				t.Fatalf("PermissionPage: %v", err)
			}
			if got != tc.want {
				t.Errorf("page %q, want %q", got, tc.want)
			}
			if want := "POST /localapi/v0/query-feature?feature=" + tc.feature; asked != want {
				t.Errorf("asked %q, want %q", asked, want)
			}
		})
	}
}

// proxyRequest writes one request line on a bridge's local dial proxy and reads its answer.
func proxyRequest(t *testing.T, b *Bridge, req dialRequest) (net.Conn, *bufio.Reader, dialResponse) {
	t.Helper()
	conn, err := net.DialTimeout("tcp", b.DialAddr(), 5*time.Second)
	if err != nil {
		t.Fatalf("dial proxy: %v", err)
	}
	line, _ := json.Marshal(req)
	if _, err := conn.Write(append(line, '\n')); err != nil {
		t.Fatalf("write proxy request: %v", err)
	}
	reader := bufio.NewReader(conn)
	_ = conn.SetReadDeadline(time.Now().Add(20 * time.Second))
	respLine, err := reader.ReadBytes('\n')
	if err != nil {
		t.Fatalf("read proxy response: %v", err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	var resp dialResponse
	if err := json.Unmarshal(respLine, &resp); err != nil {
		t.Fatalf("parse proxy response: %v", err)
	}
	return conn, reader, resp
}

// A dial-only device listens on its tailnet while the proxy connection that
// asked stays open (a move's reach check, docs/devices.md "The Ready list"):
// a peer's dial reaches the asker's loopback channel under the token, the
// answer names this device's addresses, and closing the ask stops the listen.
func TestBridgeListenThroughDialProxy(t *testing.T) {
	ctrl := startTestControl(t)
	controlURL := ctrl.HTTPTestServer.URL

	forwardLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen forward channel: %v", err)
	}
	t.Cleanup(func() { _ = forwardLn.Close() })

	const destToken = "dest-secret-token-256-bit"
	const peerToken = "peer-secret-token-256-bit"
	start := func(name, token string) (*Bridge, StatusEvent) {
		events := make(chan StatusEvent, 32)
		b, err := StartBridge(StartConfig{
			StateDir:   filepath.Join(t.TempDir(), name),
			Hostname:   name,
			Token:      token,
			ControlURL: controlURL,
		}, func(v any) {
			if ev, ok := v.(StatusEvent); ok {
				select {
				case events <- ev:
				default:
				}
			}
		})
		if err != nil {
			t.Fatalf("start %s bridge: %v", name, err)
		}
		t.Cleanup(func() { _ = b.Close() })
		return b, waitForRunning(t, ctrl, events)
	}
	dest, destStatus := start("infinitary-dest", destToken)
	peer, _ := start("infinitary-old-home", peerToken)
	target := net.JoinHostPort(destStatus.TailscaleIPs[0], "47623")

	// A forward address off loopback listens nowhere.
	offLoopback, _, refused := proxyRequest(t, dest, dialRequest{Token: destToken, Listen: 47623, ForwardAddr: "10.0.0.5:9"})
	_ = offLoopback.Close()
	if refused.OK {
		t.Fatal("expected a listen forwarding off loopback to be refused")
	}

	control, _, listening := proxyRequest(t, dest, dialRequest{Token: destToken, Listen: 47623, ForwardAddr: forwardLn.Addr().String()})
	if !listening.OK {
		t.Fatalf("listen failed: %s", listening.Error)
	}
	if len(listening.TailscaleIPs) == 0 || listening.TailscaleIPs[0] != destStatus.TailscaleIPs[0] || listening.DNSName != destStatus.DNSName {
		t.Fatalf("listen answered %+v, want the device's own %v and %q", listening, destStatus.TailscaleIPs, destStatus.DNSName)
	}

	// The first connection forwarded answers through the asker's channel; any later one is closed at once.
	heard := make(chan forwardHeader, 1)
	go func() {
		for first := true; ; first = false {
			conn, err := forwardLn.Accept()
			if err != nil {
				return
			}
			if !first {
				_ = conn.Close()
				continue
			}
			go func(conn net.Conn) {
				defer conn.Close()
				reader := bufio.NewReader(conn)
				line, err := reader.ReadBytes('\n')
				if err != nil {
					return
				}
				var hdr forwardHeader
				if json.Unmarshal(line, &hdr) == nil {
					heard <- hdr
				}
				buf := make([]byte, 32)
				n, _ := reader.Read(buf)
				_, _ = conn.Write([]byte("dest:" + string(buf[:n])))
			}(conn)
		}
	}()

	dialed, reader, resp := proxyRequest(t, peer, dialRequest{Token: peerToken, Target: target})
	if !resp.OK {
		t.Fatalf("peer could not dial the listen: %s", resp.Error)
	}
	if _, err := dialed.Write([]byte("hello")); err != nil {
		t.Fatalf("write through listen: %v", err)
	}
	reply := make([]byte, 32)
	_ = dialed.SetReadDeadline(time.Now().Add(10 * time.Second))
	n, err := reader.Read(reply)
	if err != nil && err != io.EOF {
		t.Fatalf("read through listen: %v", err)
	}
	if got := string(reply[:n]); got != "dest:hello" {
		t.Fatalf("unexpected reply through listen: %q", got)
	}
	_ = dialed.Close()
	select {
	case hdr := <-heard:
		if hdr.Token != destToken {
			t.Fatalf("expected the asker's token, got %q", hdr.Token)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for the forwarded header")
	}

	// Closing the ask stops the listen: the peer's dials there soon find nothing listening.
	_ = control.Close()
	deadline := time.Now().Add(15 * time.Second)
	for {
		again, _, after := proxyRequest(t, peer, dialRequest{Token: peerToken, Target: target})
		_ = again.Close()
		if !after.OK {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the listen still answered after its ask closed")
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// dialAsAnyone reaches name:443 of dest as Tailscale's Funnel relay does for a
// device outside the network: a request to dest's peer API, which then carries
// that device's bytes.
func dialAsAnyone(relay, dest *Bridge, name string) (net.Conn, *bufio.Reader, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	st, err := dest.lc.StatusWithoutPeers(ctx)
	if err != nil {
		return nil, nil, err
	}
	if len(st.Self.PeerAPIURL) == 0 {
		return nil, nil, fmt.Errorf("no peer API yet")
	}
	at := strings.TrimPrefix(st.Self.PeerAPIURL[0], "http://")
	conn, err := relay.srv.Dial(ctx, "tcp", at)
	if err != nil {
		return nil, nil, err
	}
	_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
	req, _ := http.NewRequest("POST", "/v0/ingress", nil)
	req.Host = at
	req.Header.Set("Tailscale-Ingress-Src", "203.0.113.7:51234")
	req.Header.Set("Tailscale-Ingress-Target", name+":443")
	if err := req.Write(conn); err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	reader := bufio.NewReader(conn)
	res, err := http.ReadResponse(reader, req)
	if err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	if res.StatusCode != http.StatusSwitchingProtocols {
		_ = conn.Close()
		return nil, nil, fmt.Errorf("relay answered %d", res.StatusCode)
	}
	return conn, reader, nil
}

// From the ask for a switch that lets any device open the web address, off at
// first (docs/browser-door.md, "Any device"): the device takes connections from
// the internet only while such a listen is open, passes their bytes on as they
// came for the door to answer, never names the relay as the caller, and says
// apart that its network does not allow it. A helper that was killed leaves
// nothing open.
func TestBridgeFunnelListen(t *testing.T) {
	ctrl := startTestControl(t)
	ctrl.DNSConfig = &tailcfg.DNSConfig{Proxied: true}
	ctrl.DefaultNodeCapabilities = &tailcfg.NodeCapMap{nodecap.HTTPS: nil}
	forwardLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen forward channel: %v", err)
	}
	t.Cleanup(func() { _ = forwardLn.Close() })

	const token = "home-secret-token-256-bit"
	homeState := filepath.Join(t.TempDir(), "home")
	start := func(name, stateDir string) (*Bridge, StatusEvent) {
		events := make(chan StatusEvent, 32)
		b, err := StartBridge(StartConfig{
			StateDir:   stateDir,
			Hostname:   name,
			Token:      token,
			ControlURL: ctrl.HTTPTestServer.URL,
		}, func(v any) {
			if ev, ok := v.(StatusEvent); ok {
				select {
				case events <- ev:
				default:
				}
			}
		})
		if err != nil {
			t.Fatalf("start %s bridge: %v", name, err)
		}
		t.Cleanup(func() { _ = b.Close() })
		return b, waitForRunning(t, ctrl, events)
	}
	home, homeStatus := start("infinitary-home", homeState)
	relay, _ := start("relay", filepath.Join(t.TempDir(), "relay"))
	eventually := func(what string, ok func() bool) {
		t.Helper()
		for deadline := time.Now().Add(20 * time.Second); !ok(); time.Sleep(100 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("timed out: %s", what)
			}
		}
	}
	self := func(b *Bridge) *ipnstate.PeerStatus {
		st, err := b.lc.StatusWithoutPeers(context.Background())
		if err != nil {
			t.Fatalf("status: %v", err)
		}
		return st.Self
	}
	savedOn := func(b *Bridge) bool {
		cfg, err := b.lc.GetServeConfig(context.Background())
		if err != nil {
			t.Fatalf("serve config: %v", err)
		}
		return cfg != nil && len(cfg.AllowFunnel) > 0
	}
	ask := dialRequest{Token: token, Listen: 443, Funnel: true, ForwardAddr: forwardLn.Addr().String()}

	refusedAsk, _, refused := proxyRequest(t, home, ask)
	_ = refusedAsk.Close()
	if refused.OK || !refused.NotAllowed {
		t.Fatalf("a network without Funnel answered %+v, want it refused as not allowed", refused)
	}

	ctrl.SetNodeCapMap(self(home).PublicKey, tailcfg.NodeCapMap{
		nodecap.HTTPS:                      nil,
		nodecap.Funnel:                     nil,
		nodecap.FunnelPorts + "?ports=443": nil,
	})
	eventually("the network allows Funnel", func() bool { return self(home).HasCap(nodecap.Funnel) })
	// Tailscale's relays are peers only the peer API answers.
	ctrl.SetUnsignedPeerAPIOnly(self(relay).PublicKey, true)

	if conn, _, err := dialAsAnyone(relay, home, homeStatus.DNSName); err == nil {
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		if n, err := conn.Read(make([]byte, 1)); n > 0 || err == nil {
			t.Fatal("any device reached this one before it was asked to")
		}
		_ = conn.Close()
	}

	control, _, listening := proxyRequest(t, home, ask)
	if !listening.OK || listening.DNSName != homeStatus.DNSName {
		t.Fatalf("listen answered %+v, want it open at %q", listening, homeStatus.DNSName)
	}

	heard := make(chan forwardHeader, 1)
	go func() {
		conn, err := forwardLn.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		reader := bufio.NewReader(conn)
		line, err := reader.ReadBytes('\n')
		if err != nil {
			return
		}
		var hdr forwardHeader
		if json.Unmarshal(line, &hdr) == nil {
			heard <- hdr
		}
		buf := make([]byte, 32)
		n, _ := reader.Read(buf)
		_, _ = conn.Write([]byte("door:" + string(buf[:n])))
	}()
	var conn net.Conn
	var reader *bufio.Reader
	eventually("any device reaches the address", func() bool {
		conn, reader, err = dialAsAnyone(relay, home, homeStatus.DNSName)
		return err == nil
	})
	if _, err := conn.Write([]byte("hello")); err != nil {
		t.Fatalf("write: %v", err)
	}
	reply := make([]byte, 32)
	n, err := reader.Read(reply)
	if got := string(reply[:n]); got != "door:hello" {
		t.Fatalf("read %q (%v), want the bytes passed on and answered as they came", got, err)
	}
	_ = conn.Close()
	if hdr := <-heard; hdr.Token != token || hdr.Caller != (CallerFacts{}) {
		t.Fatalf("forwarded under %+v, want the asker's token and no caller", hdr)
	}

	_ = control.Close()
	eventually("closing the ask turns it off", func() bool { return !savedOn(home) })

	// What a killed helper leaves: the setting saved as on, with nothing listening.
	leave := func() {
		cfg := &ipn.ServeConfig{AllowFunnel: map[ipn.HostPort]bool{ipn.HostPort(homeStatus.DNSName + ":443"): true}}
		if err := home.lc.SetServeConfig(context.Background(), cfg); err != nil {
			t.Fatalf("save the setting: %v", err)
		}
	}
	leave()
	control, _, listening = proxyRequest(t, home, ask)
	if !listening.OK {
		t.Fatalf("listen after a killed helper: %s", listening.Error)
	}
	_ = control.Close()
	eventually("a setting a killed helper left goes with the next listen", func() bool { return !savedOn(home) })

	leave()
	_ = home.Close()
	home, _ = start("infinitary-home", homeState)
	eventually("a setting a killed helper left goes at the next start", func() bool { return !savedOn(home) })
}

// Outside issue #2113: with Tailscale's control service out of reach, the
// device waits in NeedsLogin with no sign-in link, and Tailscale names why in
// its login-state health warning (the reproduction's H5 and H9 readings). The
// status line carries that error so Settings -> Devices can say the sign-in
// service was not reached, and it goes once the control service answers with
// a sign-in link.
func TestBridgeStatusCarriesLoginErrorUntilControlAnswers(t *testing.T) {
	derpMap := integration.RunDERPAndSTUN(t, t.Logf, "127.0.0.1")
	ctrl := &testcontrol.Server{
		DERPMap:          derpMap,
		MagicDNSDomain:   "tail-test.ts.net",
		AllNodesSameUser: true,
		RequireAuth:      true,
	}
	ctrl.HTTPTestServer = httptest.NewUnstartedServer(ctrl)
	ctrl.HTTPTestServer.Start()
	t.Cleanup(ctrl.HTTPTestServer.Close)

	// The control address refuses every connection until the gate opens, then
	// reaches the control service.
	gate, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen control gate: %v", err)
	}
	addr := gate.Addr().String()
	_ = gate.Close()
	var reopened net.Listener
	t.Cleanup(func() {
		if reopened != nil {
			_ = reopened.Close()
		}
	})

	events := make(chan StatusEvent, 64)
	b, err := StartBridge(StartConfig{
		StateDir:   filepath.Join(t.TempDir(), "ts"),
		Hostname:   "infinitary-pc",
		Token:      "login-error-token",
		ControlURL: "http://" + addr,
	}, func(v any) {
		if ev, ok := v.(StatusEvent); ok {
			select {
			case events <- ev:
			default:
			}
		}
	})
	if err != nil {
		t.Fatalf("start bridge: %v", err)
	}
	t.Cleanup(func() { _ = b.Close() })

	wantErr := fmt.Sprintf("fetch control key: Get %q: dial tcp %s: connect: connection refused",
		fmt.Sprintf("http://%s/key?v=%d", addr, tailcfg.CurrentCapabilityVersion), addr)
	var refused StatusEvent
	deadline := time.After(30 * time.Second)
	for refused.LoginError == "" {
		select {
		case refused = <-events:
		case <-deadline:
			t.Fatal("no status line carried a login error within 30 s of the control address refusing")
		}
	}
	if refused.BackendState != "NeedsLogin" || refused.AuthURL != "" || refused.LoginError != wantErr {
		t.Fatalf("refused control: got state %q, link %q, login error %q; want NeedsLogin, no link, %q",
			refused.BackendState, refused.AuthURL, refused.LoginError, wantErr)
	}

	reopened, err = net.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("reopen control address: %v", err)
	}
	target := ctrl.HTTPTestServer.Listener.Addr().String()
	go func() {
		for {
			c, err := reopened.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				up, err := net.Dial("tcp", target)
				if err != nil {
					_ = c.Close()
					return
				}
				go func() { _, _ = io.Copy(up, c); _ = up.Close() }()
				_, _ = io.Copy(c, up)
				_ = c.Close()
			}(c)
		}
	}()

	deadline = time.After(60 * time.Second)
	for {
		select {
		case ev := <-events:
			if ev.AuthURL == "" {
				continue
			}
			if ev.BackendState != "NeedsLogin" || ev.LoginError != "" {
				t.Fatalf("once control answered: got state %q, login error %q with link %q; want NeedsLogin and no login error",
					ev.BackendState, ev.LoginError, ev.AuthURL)
			}
			return
		case <-deadline:
			t.Fatal("no sign-in link within 60 s of the control service answering")
		}
	}
}
