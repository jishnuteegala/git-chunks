package cli

import (
	"errors"
	"fmt"
	"math"
	"math/big"
	"math/rand"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestFormalChunkFilesContract(t *testing.T) {
	verify := func(files []File, maxFiles int, maxSize int64) {
		t.Helper()
		orig := slices.Clone(files)
		chunks := chunkFiles(files, maxFiles, maxSize)
		if !slices.Equal(files, orig) {
			t.Fatalf("chunkFiles mutated input slice for maxFiles=%d maxSize=%d", maxFiles, maxSize)
		}

		// Determinism: a second call returns the exact same partition.
		chunks2 := chunkFiles(files, maxFiles, maxSize)
		if len(chunks) != len(chunks2) {
			t.Fatalf("nondeterministic chunk count %d vs %d", len(chunks), len(chunks2))
		}
		for i := range chunks {
			if !slices.Equal(chunks[i], chunks2[i]) {
				t.Fatalf("nondeterministic chunk[%d]: %v vs %v", i, chunks[i], chunks2[i])
			}
		}

		// A1 + A2: exact order-preserving partition of non-empty chunks.
		if len(files) == 0 {
			if len(chunks) != 0 {
				t.Fatalf("empty input produced %d chunks, want 0", len(chunks))
			}
			return
		}
		var flat []File
		sums := make([]int64, len(chunks))
		for i, c := range chunks {
			if len(c) == 0 {
				t.Fatalf("empty chunk at index %d for files=%v maxFiles=%d maxSize=%d", i, files, maxFiles, maxSize)
			}
			var sum int64
			for _, f := range c {
				sum += f.Size
			}
			if got := chunkSize(c); got != sum {
				t.Fatalf("chunkSize(%v) = %d, want %d", c, got, sum)
			}
			sums[i] = sum

			// A3: file-count bound.
			if maxFiles > 0 && len(c) > maxFiles {
				t.Fatalf("chunk[%d] has %d files > maxFiles=%d (files=%v)", i, len(c), maxFiles, files)
			}
			// A4: size bound (single oversized file is the sole exception).
			if maxSize > 0 && sum > maxSize && len(c) > 1 {
				t.Fatalf("chunk[%d] has size %d > maxSize=%d with %d files (files=%v)", i, sum, maxSize, len(c), files)
			}
			flat = append(flat, c...)
		}
		if !slices.Equal(flat, files) {
			t.Fatalf("flattened chunks %v != input %v (maxFiles=%d maxSize=%d)", flat, files, maxFiles, maxSize)
		}

		// A5: greedy maximality - no chunk could have absorbed the next chunk's first file.
		for i := 0; i+1 < len(chunks); i++ {
			next := chunks[i+1][0]
			fitsCount := maxFiles == 0 || len(chunks[i])+1 <= maxFiles
			fitsSize := maxSize == 0 || sums[i]+next.Size <= maxSize
			if fitsCount && fitsSize {
				t.Fatalf("premature split between chunk[%d]=%v and chunk[%d]=%v (maxFiles=%d maxSize=%d)", i, chunks[i], i+1, chunks[i+1], maxFiles, maxSize)
			}
		}
	}

	// Exhaustively enumerate every sequence of length 0..5 over sizes {0,1,2,3,4}
	// across all (maxFiles, maxSize) in [0..4] x [0..6] (3,906 x 35 = 136,710 cases).
	alphabet := []int64{0, 1, 2, 3, 4}
	var seq []File
	cases := 0
	var walk func(target int)
	walk = func(target int) {
		if len(seq) == target {
			for maxFiles := 0; maxFiles <= 4; maxFiles++ {
				for maxSize := int64(0); maxSize <= 6; maxSize++ {
					verify(seq, maxFiles, maxSize)
					cases++
				}
			}
			return
		}
		idx := len(seq)
		for _, sz := range alphabet {
			seq = append(seq, File{Path: fmt.Sprintf("f%d", idx), Size: sz})
			walk(target)
			seq = seq[:idx]
		}
	}
	for length := 0; length <= 5; length++ {
		walk(length)
	}

	// Boundary-size sequences around large realistic sizes (sum <= 2^54, well below int64 overflow).
	const big int64 = 1 << 50
	boundarySizes := []int64{0, 1, big - 1, big, big + 1}
	var bseq []File
	var walkBig func(target int)
	walkBig = func(target int) {
		if len(bseq) == target {
			for _, maxFiles := range []int{0, 1, 2, 3} {
				for _, maxSize := range []int64{0, 1, big - 1, big, big + 1, 2 * big} {
					verify(bseq, maxFiles, maxSize)
					cases++
				}
			}
			return
		}
		idx := len(bseq)
		for _, sz := range boundarySizes {
			bseq = append(bseq, File{Path: fmt.Sprintf("b%d", idx), Size: sz})
			walkBig(target)
			bseq = bseq[:idx]
		}
	}
	for length := 0; length <= 4; length++ {
		walkBig(length)
	}
	t.Logf("chunkFiles verified across %d cases", cases)
}

func wantOptionsValid(opts Options) bool {
	if strings.TrimSpace(opts.Repo) == "" {
		return false
	}
	if opts.MaxFiles < 0 || opts.MaxSize < 0 {
		return false
	}
	if opts.MaxFiles == 0 && opts.MaxSize == 0 {
		return false
	}
	if opts.Retries < 0 || opts.Retries > maxPushRetries {
		return false
	}
	if opts.SpacingSet {
		if opts.SpacingMin <= 0 || opts.SpacingMax <= 0 || opts.SpacingMin > opts.SpacingMax {
			return false
		}
		if !opts.Push && !opts.DryRun {
			return false
		}
	}
	if opts.JSON && !opts.DryRun {
		return false
	}
	if strings.TrimSpace(opts.Message) == "" && (!opts.DryRun || opts.MessageSet) {
		return false
	}
	if strings.TrimSpace(opts.Remote) == "" && (opts.Push || opts.RemoteSet) {
		return false
	}
	if strings.HasPrefix(opts.Remote, "-") {
		return false
	}
	if opts.BranchSet && strings.TrimSpace(opts.Branch) == "" {
		return false
	}
	if strings.HasPrefix(opts.Branch, "-") || strings.Contains(opts.Branch, ":") {
		return false
	}
	return true
}

func TestFormalValidateOptionsContract(t *testing.T) {
	check := func(opts Options) {
		t.Helper()
		err := validateOptions(opts)
		want := wantOptionsValid(opts)
		if (err == nil) != want {
			t.Fatalf("validateOptions(%+v): err=%v, wantValid=%v", opts, err, want)
		}
		if err != nil {
			var usageErr *UsageError
			if !errors.As(err, &usageErr) {
				t.Fatalf("validateOptions(%+v) returned non-UsageError %T: %v", opts, err, err)
			}
		}
		// Security invariants asserted independently of wantOptionsValid.
		if err == nil && strings.HasPrefix(opts.Remote, "-") {
			t.Fatalf("option-like remote accepted: %+v", opts)
		}
		if err == nil && (strings.HasPrefix(opts.Branch, "-") || strings.Contains(opts.Branch, ":")) {
			t.Fatalf("unsafe branch accepted: %+v", opts)
		}
	}

	cases := 0
	for mask := 0; mask < 1<<7; mask++ {
		base := Options{
			Repo:       ".",
			MaxFiles:   1,
			MaxSize:    0,
			Message:    "chunk",
			Remote:     "origin",
			Branch:     "main",
			Retries:    3,
			SpacingMin: time.Second,
			SpacingMax: 2 * time.Second,
			DryRun:     mask&(1<<0) != 0,
			JSON:       mask&(1<<1) != 0,
			Push:       mask&(1<<2) != 0,
			MessageSet: mask&(1<<3) != 0,
			RemoteSet:  mask&(1<<4) != 0,
			BranchSet:  mask&(1<<5) != 0,
			SpacingSet: mask&(1<<6) != 0,
		}

		// Cross-product of criteria, remote injection, and branch/refspec injection.
		for _, mf := range []int{-1, 0, 1} {
			for _, ms := range []Size{-1, 0, 1} {
				for _, remote := range []string{"", " ", "origin", "-u", "--upload-pack=sh"} {
					for _, branch := range []string{"", " ", "main", "-f", "HEAD:main", ":main"} {
						o := base
						o.MaxFiles, o.MaxSize, o.Remote, o.Branch = mf, ms, remote, branch
						check(o)
						cases++
					}
				}
			}
		}

		// Sweep repo, message, retries, and spacing boundaries across all 128 boolean modes.
		for _, repo := range []string{"", " \t ", "."} {
			o := base
			o.Repo = repo
			check(o)
			cases++
		}
		for _, msg := range []string{"", " \t ", "chunk"} {
			o := base
			o.Message = msg
			check(o)
			cases++
		}
		for _, retries := range []int{-1, 0, 1, maxPushRetries, maxPushRetries + 1, 64} {
			o := base
			o.Retries = retries
			check(o)
			cases++
		}
		for _, sp := range [][2]time.Duration{
			{0, 0},
			{-time.Second, time.Second},
			{time.Second, 0},
			{2 * time.Second, time.Second},
			{time.Second, time.Second},
			{time.Second, 2 * time.Second},
		} {
			o := base
			o.SpacingMin, o.SpacingMax = sp[0], sp[1]
			check(o)
			cases++
		}
	}
	t.Logf("validateOptions verified across %d cases", cases)
}

func oracleParseSize(value string) (int64, bool) {
	v := strings.ToUpper(strings.TrimSpace(value))
	if v == "" {
		return 0, false
	}
	v = strings.TrimSuffix(v, "B")
	if v == "" {
		return 0, false
	}
	var mult int64 = 1
	switch v[len(v)-1] {
	case 'K':
		mult, v = 1<<10, v[:len(v)-1]
	case 'M':
		mult, v = 1<<20, v[:len(v)-1]
	case 'G':
		mult, v = 1<<30, v[:len(v)-1]
	}
	if v == "" || strings.ContainsAny(v, " \t\r\n") {
		return 0, false
	}
	// Reject non-decimal spellings only when big.Rat disagrees; ParseFloat accepts decimal/scientific.
	r, ok := new(big.Rat).SetString(v)
	if !ok || r.Sign() <= 0 {
		return 0, false
	}
	bytes := new(big.Rat).Mul(r, big.NewRat(mult, 1))
	if bytes.Cmp(big.NewRat(1, 1)) < 0 {
		return 0, false
	}
	maxInt := new(big.Rat).SetInt64(math.MaxInt64)
	if bytes.Cmp(maxInt) >= 0 {
		return 0, false
	}
	q := new(big.Int).Quo(bytes.Num(), bytes.Denom())
	if !q.IsInt64() || q.Int64() < 1 {
		return 0, false
	}
	return q.Int64(), true
}

func TestFormalSizeSetContract(t *testing.T) {
	prefixes := []string{"", " ", "\t"}
	signs := []string{"", "+", "-"}
	stems := []string{
		"", "0", "0.0", "0.0001", "0.5", "0.999", "1", "1.5", "2.25", "10", "50", "500", "1024",
		"8589934591", "8589934592", // 2^33 - 1 and 2^33 (G overflow boundary)
		"9223372036854774784", // largest float64 < 2^63
		"9223372036854775807", // math.MaxInt64 (rounds to 2^63 in float64 -> rejected)
		"9223372036854775808", // 2^63
		"NaN", "Inf", "abc",
	}
	suffixes := []string{"", "B", "b", "K", "k", "KB", "kb", "M", "m", "MB", "G", "g", "GB", "T", "TB", "KiB", "MiB", "BB", "GGB"}

	cases := 0
	for _, pre := range prefixes {
		for _, sign := range signs {
			for _, stem := range stems {
				for _, suf := range suffixes {
					input := pre + sign + stem + suf + pre
					const sentinel Size = 42
					s := sentinel
					err := s.Set(input)
					cases++

					if err != nil {
						if s != sentinel {
							t.Fatalf("Size.Set(%q) mutated receiver on error: got %d, want %d", input, s, sentinel)
						}
					} else {
						if int64(s) < 1 {
							t.Fatalf("Size.Set(%q) produced non-positive size %d", input, s)
						}
					}

					// Exact oracle check where float64 has full precision (<= 2^53) and decimal syntax.
					if stem == "9223372036854775807" {
						// 2^63-1 rounds up to 2^63 in float64, so Size.Set rejects it conservatively.
						if err == nil {
							t.Fatalf("Size.Set(%q) unexpectedly accepted %d", input, s)
						}
						continue
					}
					want, wantOK := oracleParseSize(input)
					if (err == nil) != wantOK {
						t.Fatalf("Size.Set(%q): ok=%v (val=%d, err=%v), oracle ok=%v (want=%d)", input, err == nil, s, err, wantOK, want)
					}
					if wantOK && int64(s) != want {
						t.Fatalf("Size.Set(%q) = %d, oracle want %d", input, s, want)
					}
				}
			}
		}
	}
	t.Logf("Size.Set verified across %d cases", cases)
}

func TestFormalSpacingContract(t *testing.T) {
	atoms := []string{"", "0s", "-1s", "1ms", "1s", "30s", "2m", "bad"}
	parseAtom := func(s string) (time.Duration, bool) {
		if s == "" {
			return 0, false
		}
		d, err := time.ParseDuration(s)
		return d, err == nil && d > 0
	}

	cases := 0
	for _, a := range atoms {
		lo, hi, err := parseSpacing(a)
		want, ok := parseAtom(a)
		cases++
		if (err == nil) != ok {
			t.Fatalf("parseSpacing(%q): err=%v, wantOK=%v", a, err, ok)
		}
		if ok && (lo != want || hi != want) {
			t.Fatalf("parseSpacing(%q) = (%v,%v), want (%v,%v)", a, lo, hi, want, want)
		}
	}
	for _, a := range atoms {
		for _, b := range atoms {
			input := a + "-" + b
			lo, hi, err := parseSpacing(input)
			cases++
			// Leading "-" like "-1s" has no separator after index 0; treat as single duration.
			wantLo, okA := parseAtom(a)
			wantHi, okB := parseAtom(b)
			wantOK := a != "" && okA && okB && wantLo <= wantHi
			if (err == nil) != wantOK {
				t.Fatalf("parseSpacing(%q): err=%v, wantOK=%v", input, err, wantOK)
			}
			if wantOK && (lo != wantLo || hi != wantHi) {
				t.Fatalf("parseSpacing(%q) = (%v,%v), want (%v,%v)", input, lo, hi, wantLo, wantHi)
			}
		}
	}
	if _, _, err := parseSpacing("1s-2s-3s"); err == nil {
		t.Fatal("parseSpacing(1s-2s-3s) should fail")
	}
	cases++

	// randomSpacing: bounds and full endpoint reachability.
	rng := rand.New(rand.NewSource(1))
	for gap := time.Duration(0); gap <= 5; gap++ {
		lo := 10 * time.Nanosecond
		hi := lo + gap
		seen := make(map[time.Duration]bool)
		for range 500 {
			got := randomSpacing(rng, lo, hi)
			if got < lo || got > hi {
				t.Fatalf("randomSpacing(%v,%v) = %v out of bounds", lo, hi, got)
			}
			seen[got] = true
		}
		if len(seen) != int(gap)+1 {
			t.Fatalf("randomSpacing(%v,%v) hit %d distinct values, want %d", lo, hi, len(seen), gap+1)
		}
		cases++
	}
	t.Logf("parseSpacing/randomSpacing verified across %d cases", cases)
}

func TestFormalRedactRemoteContract(t *testing.T) {
	schemes := []string{"http", "https", "ssh", "git", "custom+1.0-a"}
	creds := []string{"cred_user", "cred_user:s3cr3t_tok", "cred_tok:", "cred_a:b:c", "u%401:p%2F2"}
	hosts := []string{"example.com", "example.com:8443", "127.0.0.1:8080"}
	paths := []string{"", "/org/repo.git", "/org/user@repo.git"}

	cases := 0
	for _, scheme := range schemes {
		for _, cred := range creds {
			for _, host := range hosts {
				for _, path := range paths {
					url := scheme + "://" + cred + "@" + host + path
					wantURL := scheme + "://[redacted]@" + host + path

					got := redactRemote(url)
					cases++
					if got != wantURL {
						t.Fatalf("redactRemote(%q) = %q, want %q", url, got, wantURL)
					}
					if strings.Contains(got, cred) {
						t.Fatalf("credential %q leaked in %q", cred, got)
					}

					// Embedded in multi-URL git stderr line.
					line := "fatal: could not read from " + url + " or " + url
					wantLine := "fatal: could not read from " + wantURL + " or " + wantURL
					gotLine := redactRemote(line)
					cases++
					if gotLine != wantLine {
						t.Fatalf("redactRemote(stderr) = %q, want %q", gotLine, wantLine)
					}
					if strings.Contains(gotLine, cred) {
						t.Fatalf("credential %q leaked in stderr %q", cred, gotLine)
					}
				}
			}
		}
	}

	// Userinfo with no host: what follows the `@` does not affect redaction,
	// but pin the behavior for end-of-string and hostless-path forms.
	for _, scheme := range schemes {
		for _, cred := range creds {
			for _, suffix := range []string{"", "/org/repo.git"} {
				url := scheme + "://" + cred + "@" + suffix
				wantURL := scheme + "://[redacted]@" + suffix

				got := redactRemote(url)
				cases++
				if got != wantURL {
					t.Fatalf("redactRemote(%q) = %q, want %q", url, got, wantURL)
				}
				if strings.Contains(got, cred) {
					t.Fatalf("credential %q leaked in %q", cred, got)
				}
			}
		}
	}

	// Non-credential strings must pass through untouched.
	for _, safe := range []string{
		"origin",
		"https://example.com/org/repo.git",
		"https://example.com/org/user@repo.git",
		"git@github.com:org/repo.git",
		"/tmp/bare.git",
		"ssh://example.com/repo.git",
	} {
		cases++
		if got := redactRemote(safe); got != safe {
			t.Fatalf("redactRemote(%q) altered safe remote to %q", safe, got)
		}
	}
	t.Logf("redactRemote verified across %d cases", cases)
}

func TestFormalGitEnvContract(t *testing.T) {
	vars := []string{
		"GIT_LITERAL_PATHSPECS",
		"GIT_GLOB_PATHSPECS",
		"GIT_ICASE_PATHSPECS",
		"GIT_NOGLOB_PATHSPECS",
		"GIT_TERMINAL_PROMPT",
	}
	// Restore original values after the exhaustive subset sweep.
	type saved struct {
		val string
		ok  bool
	}
	orig := make(map[string]saved, len(vars))
	for _, k := range vars {
		v, ok := os.LookupEnv(k)
		orig[k] = saved{v, ok}
	}
	t.Cleanup(func() {
		for _, k := range vars {
			if orig[k].ok {
				_ = os.Setenv(k, orig[k].val)
			} else {
				_ = os.Unsetenv(k)
			}
		}
	})

	cases := 0
	for mask := 0; mask < 1<<len(vars); mask++ {
		cases++
		for i, k := range vars {
			if mask&(1<<i) != 0 {
				val := "1"
				if k == "GIT_LITERAL_PATHSPECS" {
					val = "0"
				}
				if err := os.Setenv(k, val); err != nil {
					t.Fatal(err)
				}
			} else {
				if err := os.Unsetenv(k); err != nil {
					t.Fatal(err)
				}
			}
		}

		env := gitEnv()
		counts := map[string]int{}
		last := map[string]string{}
		for _, item := range env {
			k, v, _ := strings.Cut(item, "=")
			counts[k]++
			last[k] = v
		}
		for _, forbidden := range []string{"GIT_GLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_NOGLOB_PATHSPECS"} {
			if counts[forbidden] != 0 {
				t.Fatalf("mask=%05b: conflicting %s leaked into gitEnv()", mask, forbidden)
			}
		}
		if counts["GIT_LITERAL_PATHSPECS"] != 1 || last["GIT_LITERAL_PATHSPECS"] != "1" {
			t.Fatalf("mask=%05b: GIT_LITERAL_PATHSPECS count=%d val=%q, want 1 / \"1\"", mask, counts["GIT_LITERAL_PATHSPECS"], last["GIT_LITERAL_PATHSPECS"])
		}
		if last["GIT_TERMINAL_PROMPT"] != "0" {
			t.Fatalf("mask=%05b: GIT_TERMINAL_PROMPT final val=%q, want \"0\"", mask, last["GIT_TERMINAL_PROMPT"])
		}
	}
	t.Logf("gitEnv verified across %d cases", cases)
}

func TestFormalTransientPushErrorPartition(t *testing.T) {
	cases := 0
	transientPhrases := []string{
		"timed out",
		"connection reset",
		"could not resolve host",
		"failed to connect",
		"remote end hung up",
		"unexpected disconnect",
		"temporarily unavailable",
		"http 5",
	}
	for _, p := range transientPhrases {
		for _, variant := range []string{p, strings.ToUpper(p), "fatal: unable to access: " + p + " while pushing"} {
			cases++
			if !isTransientPushError(errors.New(variant)) {
				t.Fatalf("isTransientPushError(%q) = false, want true", variant)
			}
		}
	}
	for _, permanent := range []string{
		"",
		"remote: Permission to repo.git denied",
		"fatal: Authentication failed for 'https://example.com/repo.git'",
		"error: failed to push some refs: [rejected] main -> main (non-fast-forward)",
		"remote: error: hook declined to update refs/heads/main",
		"fatal: repository 'https://example.com/repo.git' not found",
		"fatal: unable to access: The requested URL returned error: HTTP 403",
		"fatal: unable to access: The requested URL returned error: HTTP 404",
	} {
		cases++
		if isTransientPushError(errors.New(permanent)) {
			t.Fatalf("isTransientPushError(%q) = true, want false", permanent)
		}
	}
	t.Logf("isTransientPushError verified across %d cases", cases)
}
