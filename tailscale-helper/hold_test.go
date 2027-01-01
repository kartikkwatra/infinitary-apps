package main

import (
	"bufio"
	"io"
	"os/exec"
	"runtime"
	"testing"
	"time"
)

// TestHold is the switch that lets any device open the web address, at the
// Tailscale app: turned off, or left by an Infinitary that ended, nothing may
// stay open to the internet, so the held command ends with its holder's input.
func TestHold(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the held command here is a POSIX shell")
	}
	in, release := io.Pipe()
	said, out := io.Pipe()
	code := make(chan int, 1)
	go func() {
		code <- hold(in, out, io.Discard, []string{"/bin/sh", "-c", "echo $$; exec sleep 60"})
	}()
	pid, err := bufio.NewReader(said).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	pid = pid[:len(pid)-1]
	runs := func() bool { return exec.Command("/bin/kill", "-0", pid).Run() == nil }
	if !runs() {
		t.Fatal("the held command ended while its holder still held it")
	}
	_ = release.Close()
	select {
	case got := <-code:
		if got != 0 {
			t.Fatalf("ended with %d once released, want 0", got)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("still held 10 seconds after its holder let go")
	}
	if runs() {
		t.Fatal("the held command outlived its holder")
	}

	held, _ := io.Pipe()
	if got := hold(held, io.Discard, io.Discard, []string{"/bin/sh", "-c", "exit 3"}); got != 3 {
		t.Fatalf("a command that ended by itself answered %d, want its own 3", got)
	}
}
