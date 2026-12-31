# Web search

Settings → Web search sets up this computer, Exa, and Firecrawl. The journeys below check the SearXNG server that Skishes
installs and the pages that it reads itself. Repeat them after changing the image or the engines in
`apps/server/src/web/searxng-pod.ts`. They need Linux with Podman 5, download about 100 MB, and contact real search engines
and websites, so use harmless searches.

1. Give Podman its own storage, so that `podman` commands see only this run. Write a `storage.conf` with a `graphroot` and a
   `runroot` in a new folder on a real disk (not `/tmp`), and restart the host with
   `$V restart CONTAINERS_STORAGE_CONF=<file>`. Set the same variable for your own `podman` commands.
2. Set a password. In Settings → Web search, choose **Install** under **This computer**. The card shows **Ready**.
3. Search and read a page through the host. The fake harness does not use web tools, so run the host without `SKISHES_HARNESS`
   and add an endpoint with tools on that points at a small stub model, which calls `web_search` and `web_fetch`. Read a plain
   page and one that is built by scripts, such as `https://quotes.toscrape.com/js/`. Then read a long page with
   `max_characters: 2000`. It ends with `[Showing characters 0–2000 of …. To read on, call web_fetch with start=2000.]`,
   and a second call with `start: 2000` returns the next part at once, from the page cache, without opening Chromium. A
   page that stays a stub, even in Chromium, goes to the next provider, or comes back marked as only a stub.
   Search for some news with `published_within: "week"`. Nearly all results are from that week. Turn on **Ask all of them for
   recent news** and repeat it. The results come from this computer and Exa together, and no address appears twice.
4. Check the engines. Send about 30 different searches, 4 seconds apart, to the server's `/search?q=<words>&format=json`.
   Every one must return results, and `unresponsive_engines` names the engines that blocked it. At least two must still work.
5. Check that the pod cannot reach the home network. From the host, find an address and port that answers, such as the router's.
   Then `podman exec skishes-search-<id>-searxng python3 -c "import socket; socket.create_connection(('<address>', <port>), 3)"`
   must fail, and the same for `1.1.1.1` and `443` must work.
6. Restart the host. The card shows **Ready** again, nothing is downloaded, and `podman volume ls` does not grow.
7. Choose **Stop**, then **Remove**. `podman pod ps`, `podman volume ls`, and `podman images` are empty.

Afterwards, run `$V down` and delete the storage folder with `podman unshare rm -rf <folder>`.
