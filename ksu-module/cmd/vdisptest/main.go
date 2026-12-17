package main

import (
	"fmt"
	"os"
	"time"

	"dsh-go-ksu/internal/vdisp"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Println("usage: vdisptest <classpath>")
		os.Exit(1)
	}
	s, err := vdisp.Start(os.Args[1], 15*time.Second)
	if err != nil {
		fmt.Println("start:", err)
		os.Exit(1)
	}
	defer s.Close()
	time.Sleep(1200 * time.Millisecond)
	fmt.Print("[helper] " + s.Stderr.String())
	for _, op := range []string{"probe"} {
		pw := vdisp.NewParcelWriter()
		pw.WriteBundle(map[string]any{"op": op})
		raw := pw.Bytes()
		fmt.Printf("payload: %d bytes %x\n", len(raw), raw)
		if werr := vdisp.WriteFrame(s.StdinForTest(), raw); werr != nil {
			fmt.Println("write:", werr)
		}
		time.Sleep(400 * time.Millisecond)
		fmt.Print("[helper-after-send] " + s.Stderr.String())
		resp, err := s.Call(map[string]any{"op": op}, 8*time.Second)
		if err != nil {
			fmt.Printf("%s ERR %v\n", op, err)
			continue
		}
		fmt.Printf("%s => ", op)
		for k, v := range resp {
			fmt.Printf("%s=%v ", k, v)
		}
		fmt.Println()
	}
}
