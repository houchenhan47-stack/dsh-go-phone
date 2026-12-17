package main

import (
	"fmt"
	"os"
	"time"

	"dsh-go-ksu/internal/adbclient"
)

func main() {
	key, err := adbclient.LoadIdentity(os.Args[1])
	if err != nil {
		fmt.Println("loadkey:", err)
		return
	}
	fmt.Printf("key size=%d bits pub=%d\n", key.Priv.N.BitLen(), len(key.Pub))
	c, err := adbclient.Dial(os.Args[2], 10*time.Second, key)
	if err != nil {
		fmt.Println("dial:", err)
		return
	}
	defer c.Close()
	res := c.Shell("id -u; getprop ro.product.model", 15*time.Second)
	fmt.Printf("exit=%d mode=%s\nstdout=%q\nstderr=%q\n", res.ExitCode, res.Mode, res.Stdout, res.Stderr)
}
