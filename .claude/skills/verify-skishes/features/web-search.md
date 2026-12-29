# Web search

Settings → Web search sets up Exa and Firecrawl. The journeys below check the Firecrawl server that Skishes installs.
Repeat them after changing an image in `apps/server/src/web/firecrawl-pod.ts`. They need Linux with Podman 5,
download about 1.3 GB, and contact real search engines and websites, so use harmless searches.

1. Give Podman its own storage, so that `podman` commands see only this run. Write a `storage.conf` with a `graphroot` and a
   `runroot` in a new folder on a real disk (not `/tmp`), and restart the host with
   `$V restart CONTAINERS_STORAGE_CONF=<file>`. Set the same variable for your own `podman` commands.
2. Set a password. In Settings → Web search, choose **Set up Firecrawl**, **This computer**, **Install**. The card counts to
   6, starts, and shows **Ready**.
3. Search and read a page through the host. The fake harness does not use web tools, so run the host without `SKISHES_HARNESS`
   and add an endpoint with tools on that points at a small stub model, which calls `web_search` and `web_fetch`.
4. Check that the pod cannot reach the home network. From the host, find an address and port that answers, such as the router's.
   Then `podman exec skishes-firecrawl-<id>-redis nc -w2 -z <address> <port>` must fail, and the same for `1.1.1.1 443` must work.
5. Restart the host. The card shows **Starting**, then **Ready**, and nothing is downloaded.
6. Choose **Stop**, then **Remove**. `podman pod ps`, `podman volume ls`, and then `podman images` are empty.

Afterwards, run `$V down` and delete the storage folder with `podman unshare rm -rf <folder>`.
