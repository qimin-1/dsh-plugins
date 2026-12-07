# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately
through GitHub's **Security → Report a vulnerability** flow on this repository.
Include what you did, what happened, and the impact you believe it has.

Expect an acknowledgement within a few days. If the report is valid, the fix and
a short advisory follow; credit is given unless you ask otherwise.

## Scope

These plugins run inside DeepSeek Harness, in the user's own DSH process, with
the user's own permissions. Relevant classes of issue:

- **Credential exposure** — a plugin sending a secret somewhere it should not go,
  logging one, or putting one on a rendered surface.
- **Path escape** — a plugin reading or writing outside the directory it is
  supposed to own.
- **Command injection** — `dsh-depgraph` builds and runs shell commands on local
  and remote hosts; an unsanitised value reaching a shell is in scope.
- **Model-output trust** — treating model output as an instruction without a
  boundary. In particular `dsh-depgraph` and `dsh-perception` feed scanned facts
  back to the model; content that arrives from a scanned machine must never gain
  command authority.
- **Persisted-state poisoning** — a plugin writing into another plugin's or DSH
  core's state.

Out of scope:

- Vulnerabilities in DeepSeek Harness itself — report those upstream.
- Anything that requires the attacker to already control the user's machine,
  shell or DSH installation.
- The inherent risk of pointing `dsh-depgraph` at hosts you do not own.

## Design commitments

- No plugin reads a credential value it does not need. Where a secret is
  required, it is read at use time from the DSH secret store, not cached in a
  module-level variable.
- Scanned content (file contents, process names, container labels, certificate
  subjects) is data. It is never interpolated into a shell command without
  quoting, and never promoted into an instruction.
- Remote commands are built from a fixed template with arguments passed
  separately, not by string concatenation.
- Tests never contain a real host, account or key. Fixtures use
  `192.0.2.0/24` / `198.51.100.0/24` / `203.0.113.0/24` and obviously fake
  credentials such as `sk-test-not-a-real-credential`.
- The published tree is scanned for credentials, personal identity, personal
  environment traces and asset inventory before every release.

## Supported versions

The latest published version of each plugin receives fixes. Older versions are
not maintained; upgrade instructions are in each plugin's `CHANGELOG.md`.
