# Real providers

Use a disposable host to verify a turn on ChatGPT or Claude Subscription. Check
that Skishes sends context, runs its tools, and saves the answer.

## Before starting

- For ChatGPT, sign in with `$V login chatgpt` once in the verification home.
- For Claude Subscription, use Claude Code 2.1.337 or newer and sign in with
  `claude auth login` on the machine that runs Skishes, or with **Sign in** in Settings →
  Providers. To check that button without the real sign-in, put a `claude` script first on the
  `PATH` that runs `apps/server/test/fixtures/fake-claude-subscription.ts signed-out <file>`. Its
  code is `good#code`. The sign-in page opens in a new tab, which `$V browser` follows, so first
  replace `window.open` with `$V browser eval`.
- Run `$V up --real <run-id>` and `$V doctor`. Check that the specific provider you plan
  to use is ready in Settings → Providers or with `$V cli status`.

## Drive a turn

1. Run `$V cli ask --harness chatgpt --effort low "<prompt>"` or
   `$V cli ask --harness claude-subscription --model haiku "<prompt>"`.
   Ask the agent to write `provider-proof.txt` with the text `skishes-provider-ok` and
   attach it to its reply using `attach_file`. The CLI reports the attachment and
   exits successfully. Verify the content in the agent's workspace.
2. Run `$V browser start` and `$V browser open /`. In the Threads tab or sidebar,
   open the saved conversation and check that **Open provider-proof.txt** displays
   the file. Ask what was in the file and confirm the answer uses previous context.
   Save a snapshot to `evidence/real-providers/`.
3. Delete the thread from its ⋯ menu and check that `$V cli threads` no longer lists
   it. Saved context and attachments are removed with the thread.
4. Run `$V down` to stop the host and keep the evidence. If the model returns a usage
   limit or sign-in error, include the CLI transcript in the verification result.
