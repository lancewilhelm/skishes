# Skish computers

A Skish's own browser: watching it, taking control to sign in, and the cards for what the Skish does there. It needs Linux with
bubblewrap, Chromium, and Xvfb in `/usr/bin`. `apps/server/test/computers.test.ts` covers the rules with a fake browser, so run these
journeys after changing `apps/server/src/computers/worker.ts` or `AgentComputer.tsx`. They contact real websites. Use practice
sites such as `quotes.toscrape.com/login`, which takes any name and password, and never a real account.

1. Set a password, turn on **Skish computers** in Settings → Host features, and turn on **Computer** in the Skish's **Tools**, in the **Skishes tools** group.
2. Choose **Open browser**. Enter the practice site's address, click into the page, type a name, press Tab, type a password, and press Enter. The
   field below the picture hides what you type while the password field has the focus. The site shows **Logout**.
3. Search the run's `logs/` and `home/` for the password, except the `computer/` folder. Nothing may match.
4. The fake harness only opens and inspects a page (`fake computer https://example.com/`). For the other actions, run the host without
   `SKISHES_HARNESS` and add an endpoint with tools on that points at a small stub model. While you have control, `inspect` returns an
   error. After **Give back control**, it returns the signed-in page. A link opens without a card. A button and typing each show one.
5. Restart the host. A cookie with a `Max-Age` is still there. After **Clear sign-ins**, it is gone.
6. Open a page with a link that has `target="_blank"` and click it. The new window shows, and **Back** closes it.
7. Repeat step 2 after `$V browser emulate phone`. The window is narrow, a tap clicks, and a swipe scrolls.
