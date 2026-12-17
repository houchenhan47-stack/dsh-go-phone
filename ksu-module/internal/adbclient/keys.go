// Package adbclient speaks the real ADB wire protocol, in-process, so the
// module can drive the device's own adbd over 127.0.0.1:5555 instead of
// shelling out under root and calling it "adb".
package adbclient

import (
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"os"
	"strings"
)

// Key is an adb identity: the private key used to answer an AUTH token and the
// public key text adb keeps in <key>.pub ("base64 blob name"). adbd accepts
// that text verbatim in an ADB_AUTH_RSAPUBLICKEY packet, so the device never
// needs our own Android pubkey encoding.
type Key struct {
	Priv *rsa.PrivateKey
	Pub  string
}

// LoadKey reads an adb identity from disk: the private key at path plus the
// public key text at path+".pub" (or the same stem with a .pub suffix).
func LoadIdentity(path string) (*Key, error) {
	priv, err := LoadKey(path)
	if err != nil {
		return nil, err
	}
	pub := readPubText(path)
	if pub == "" {
		pub = readPubText(strings.TrimSuffix(path, ".key"))
	}
	return &Key{Priv: priv, Pub: pub}, nil
}

// readPubText returns the "base64 blob" part of an adb public key file.
func readPubText(path string) string {
	for _, candidate := range []string{path + ".pub", path} {
		if !strings.HasSuffix(candidate, ".pub") {
			continue
		}
		raw, err := os.ReadFile(candidate)
		if err != nil {
			continue
		}
		fields := strings.Fields(string(raw))
		if len(fields) == 0 {
			continue
		}
		if !strings.HasPrefix(fields[0], "QAA") || len(fields[0]) < 300 {
			continue
		}
		return fields[0]
	}
	return ""
}

// LoadKey reads an adb private key from disk. Both the PKCS#1 form that adb
// itself keeps in ~/.android/adbkey and the PKCS#8 form are accepted.
func LoadKey(path string) (*rsa.PrivateKey, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return ParseKey(raw)
}

// ParseKey decodes a PEM private key (PKCS#1 "RSA PRIVATE KEY" or PKCS#8
// "PRIVATE KEY") into an *rsa.PrivateKey.
func ParseKey(raw []byte) (*rsa.PrivateKey, error) {
	for block, rest := pem.Decode(raw); block != nil; block, rest = pem.Decode(rest) {
		switch block.Type {
		case "RSA PRIVATE KEY":
			return x509.ParsePKCS1PrivateKey(block.Bytes)
		case "PRIVATE KEY":
			key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
			if err != nil {
				return nil, err
			}
			priv, ok := key.(*rsa.PrivateKey)
			if !ok {
				return nil, errors.New("adb key is not RSA")
			}
			return priv, nil
		}
	}
	return nil, errors.New("no private key found in " + "PEM")
}
