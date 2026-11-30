# reddit-bridge

reddit 已停掉 RSS、也不再開放 API 申請，程式沒辦法直接讀 reddit。reddit-bridge 讓 Claude 透過使用者自己在 Edge 打開的頁面讀 reddit：

- **daemon**（`daemon/`，也叫 hub）：每台「需求方」機器各跑一個，在 `127.0.0.1:41738`。它有自己的佇列與 inbox（`~/.local/state/reddit-inbox`），以 MCP 提供給該機器上的 Claude Code、Grok CLI 等。
- **extension**（`extension/`，client）：Edge 的 MV3 擴充功能。一個 client 可以接多個 hub，一個 hub 也可以有多個 client（例如家裡的桌機與公司的筆電）。client 從各 hub 的佇列取網址、在 Edge 開頁、轉成 markdown 後存回排這頁的那個 hub。

```
遠端機器的 Claude / Grok ─MCP─ daemon (遠端 :41738) ◄─┬─ ssh tunnel (127.0.0.1:41739) ── Edge extension（WSL 那台）
                                                     └─ Cloudflare tunnel + Access ─── Edge extension（任何地方）
WSL 的 Claude            ─MCP─ daemon (WSL :41738)  ◄──────────────────────────────── Edge extension（WSL 那台）
```

daemon 只綁 `127.0.0.1`。別台的 hub 有兩種接法：同一個區網、有 WSL 的那台用 SSH tunnel（`systemd/reddit-bridge-tunnel.service`）；不在家的機器（沒有 WSL、連不到區網）用 Cloudflare tunnel 加 Access service token（見「從外面接 hub」）。

client 在設定好 hub 後、以及每次 extension 啟動時，會對每個 hub 打一次 `POST /ext/hello` 登記自己（名稱、版本、是否自動開頁）；之後每 30 秒的輪詢當心跳。hub 把 client 名冊存在 inbox 的 `clients.json`，需求方可以用 `list_clients` 查誰在線。

開頁的一律是 Edge：可以由使用者按 Alt+N 觸發，也可以在選項裡打開「自動開需求方排的頁面」，讓它在背景自動開（見「設定」）。daemon 都不會自己抓 reddit。

需求：hub 那台要有 Node 22.18 以上（`import.meta.main`）；client 只要 Edge（或其他 Chromium，120 以上）。

```bash
git clone git@github.com:xyzith/reddit-bridge.git
cd reddit-bridge
```

以下指令都在 repo 根目錄執行。

## Daemon

### 安裝

```bash
npm install

# 這個 hub 的 secret（extension 選項頁設定這個 hub 時填同一串）
mkdir -p ~/.config/reddit-bridge ~/.local/state/reddit-inbox
( umask 077 && openssl rand -hex 32 > ~/.config/reddit-bridge/secret )
chmod 600 ~/.config/reddit-bridge/secret

# systemd user service
mkdir -p ~/.config/systemd/user
sed -e "s#@NODE@#$(command -v node)#" -e "s#@REPO@#$PWD#" \
  systemd/reddit-bridge.service > ~/.config/systemd/user/reddit-bridge.service
systemctl --user daemon-reload
systemctl --user enable --now reddit-bridge
systemctl --user status reddit-bridge
```

安裝時會把當下 `node` 的絕對路徑寫進 service（systemd 讀不到 nvm 的 PATH）。升級或切換 Node 版本後，重跑上面的 `sed` 再 `daemon-reload`。

在別台需求方裝的步驟一樣：把 repo 放過去（`npm ci --omit=dev`），產生它自己的 secret，裝 service。

### 接上 Claude Code / Grok CLI

```bash
claude mcp add -s user --transport http reddit-bridge http://127.0.0.1:41738/mcp \
  --header "X-Auth: $(cat ~/.config/reddit-bridge/secret)"
# Grok CLI（寫進 ~/.grok/config.toml，裡面有 secret，記得 chmod 600）
grok mcp add -s user -t http -H "X-Auth: $(cat ~/.config/reddit-bridge/secret)" reddit-bridge http://127.0.0.1:41738/mcp
```

`-s user` 讓所有專案都能用；省略則只加在目前目錄（預設 scope 是 `local`）。

### 從 Edge 那台接別的 hub（SSH tunnel）

在跑 Edge 的 WSL 上，替每個遠端 hub 開一條 tunnel，各用一個本機 port（`@HOST@` 是 `~/.ssh/config` 裡的主機名，要能免密碼登入）：

```bash
sed -e "s#@HOST@#my-pi#" -e "s#@PORT@#41739#" systemd/reddit-bridge-tunnel.service \
  > ~/.config/systemd/user/reddit-bridge-tunnel.service
systemctl --user daemon-reload
systemctl --user enable --now reddit-bridge-tunnel
```

第二個遠端 hub 就把 unit 複製成別的檔名、換一個 port。

### 從外面接 hub（Cloudflare tunnel + Access）

client 不在 hub 的區網裡（例如公司筆電），就把 hub 經 Cloudflare tunnel 發布，用 Access service token 擋住其他人。順序很重要：**先建 Access app，再加 route**，不然 route 一加上去就是公開的。

1. Zero Trust → Access → Service Auth → 建一個 service token（例如 `reddit-bridge`），記下 Client ID 與 Client Secret。
2. Zero Trust → Access → Applications → 新增 Self-hosted app，網域填要用的 hostname（例如 `reddit.example.com`），policy 動作選 **Service Auth**，include 剛才的 service token。
3. Networks → Tunnels → hub 那台的 tunnel → Public hostname：同一個 hostname 指到 `http://localhost:41738`。
4. 驗證：沒帶 token 應該被擋（302 或 403）；帶 token 但沒帶 `X-Auth` 應該拿到 daemon 的 403 `{"error":"bad auth"}`。

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://reddit.example.com/ext/status
curl -s -X POST https://reddit.example.com/ext/status \
  -H "CF-Access-Client-Id: $ID" -H "CF-Access-Client-Secret: $SECRET"
```

extension 從 service worker 直接連 hub（已取得該網址的 host 權限），不走 CORS preflight，所以 Access app 不用另開 OPTIONS。

### 環境變數

| 變數 | 預設 |
| --- | --- |
| `REDDIT_INBOX_DIR` | `~/.local/state/reddit-inbox` |
| `REDDIT_BRIDGE_SECRET`（secret 檔路徑） | `~/.config/reddit-bridge/secret` |
| `REDDIT_BRIDGE_PORT` | `41738` |

改 port 要選 49152 以下：Windows 的 HNS／WinNAT 每次開機會從動態範圍（49152–65535）隨機保留整段 port，撞到時 `wslrelay` 無法轉發，Edge 就連不到 daemon（可用 `netsh int ipv4 show excludedportrange protocol=tcp` 確認）。extension 選項裡該 hub 的網址與 MCP URL 要一起改。

### MCP tools

| tool | 用途 |
| --- | --- |
| `start_research {question, query, sub?}` | 建立研究 job，把 reddit 搜尋頁排進佇列；回覆會說 client 會自動開、要按 Alt+N，還是目前離線 |
| `queue_pages {job, urls[1..10]}` | 把 reddit 網址（限 `https://www.reddit.com/`）加進 job 與佇列 |
| `job_status {job}` | 各頁已存／待開／失敗與檔名 |
| `list_jobs {}` | 進行中的 job 與進度 |
| `read_export {target}` | 讀最新一份符合的匯出（post id、sub、檔名或 reddit 網址） |
| `list_exports {limit?}` | 最近的匯出檔名與第一行 |
| `list_clients {}` | 登記過的瀏覽器 client：在線與否、是否自動開頁、最後出現時間 |
| `close_job {job}` | 關閉 job |

### HTTP（給 extension）

所有請求都要帶 `X-Auth: <secret>`，錯誤回 403。

- `POST /ext/save` `{kind, sub, id, url, title, markdown, items?, queuedUrl?}` → `{file, job?}`，上限 16MB
- `POST /ext/hello` `{client, version?, auto?}` → `{client, queued}`：client 登記（握手），寫進 `clients.json`
- `POST /ext/next` `{max?, client?}` → `{urls, remaining}`（一次最多 10 頁）；也算心跳
- `POST /ext/status` `{client?, auto?}` → `{queued, jobs}`；心跳，更新 client 最後出現時間與是否自動開頁（3 分鐘沒出現算離線）
- `POST /ext/fail` `{queuedUrl, error}` → `{job}`：client 開頁或擷取失敗，把該頁標成失敗

### 測試

```bash
npm test
```

## Extension

### 安裝

1. 載入：Edge 開 `edge://extensions`，打開「開發人員模式」→「載入解壓縮」，選 `extension/` 資料夾。WSL 裡的路徑形如 `\\wsl.localhost\Ubuntu\home\<你的帳號>\<repo 路徑>\extension`；沒有 WSL 的電腦就把 repo 下載下來（GitHub 的 Download ZIP 即可），選解開後的 `extension` 資料夾。
2. 設定 hub：在 extension 的「選項」頁填這台 client 的名稱（例如 `navi`、`surface`），再新增要接的 hub：名稱、網址、該 hub 的 secret；經 Cloudflare 的 hub 再填 CF Client ID / Secret。按「儲存」時，遠端 `https://` 網址會跳出權限要求，要允許。儲存後 extension 會馬上對每個 hub 握手。第一個 hub 是預設 hub（Alt+R、瀏覽時自動存都送那裡）。
   - 在 WSL 可以改用檔案：把 `extension/hubs.json.example` 複製成 `extension/hubs.json`（已在 `.gitignore`）填好。選項頁還沒存過時，extension 用這個檔；存過之後以選項頁為準。經 Cloudflare 的 hub 仍要在選項頁存一次，才會拿到該網址的權限。
3. 開 `edge://extensions/shortcuts` 確認下面四個快捷鍵都有綁上（跟別的擴充功能衝突時 Edge 會留空，要先清掉另一個的綁定）。
4. 把圖示固定到工具列：點網址列右側的 🧩 → reddit-bridge 旁的眼睛圖示「在工具列中顯示」，不然看不到佇列數字。
5. 改過 extension 的檔案後，在 `edge://extensions` 按重新載入，已開的 reddit 分頁要 F5 才會換上新的擷取腳本。

### 快捷鍵

| 按鍵 | 動作 |
| --- | --- |
| Alt+R | 存目前的 reddit 頁面（討論串或列表），頁面右下角出現綠色／紅色提示 |
| Alt+Shift+R | 存目前頁面的原始 HTML（除錯用） |
| Alt+N | 從各 hub 的佇列輪流取下一批（合計最多 10 頁），在背景分頁開進「reddit 研究」分頁群組，載入完自動存回排這頁的 hub |
| Alt+W | 關掉「reddit 研究」群組裡的所有分頁 |

點工具列的 reddit-bridge 圖示等同 Alt+N。

### 工具列徽章

- 數字：所有 hub 的佇列合計還有幾頁等著開（每 30 秒查一次，按任何快捷鍵後也會更新）。滑鼠移到圖示上看各 hub 的數字。
- 空白：佇列是空的。
- 紅色 `!`：所有 hub 都連不到或 secret 不對，滑鼠移到圖示上看原因。只有部分 hub 連不到時不會變紅，原因列在滑鼠提示裡。

一個 job 的頁面全部存好時會跳通知「批次完成 n/n」。

### 設定

擴充功能的「選項」有兩個開關，預設都關：

- 「瀏覽 reddit 時自動存每個討論串/列表」：你自己瀏覽到的討論串與列表頁會在載入完自動存一份到預設 hub，同一分頁同一網址只存一次；不會因此開任何新頁面。
- 「自動開需求方排的頁面」：每 30 秒問一次各 hub，有排隊的頁面就在背景分頁開進「reddit 研究」群組（同時最多 10 頁），存好就關掉分頁。3 分鐘還沒存好的頁面會回報給 hub（`job_status` 顯示「失敗」）並關掉。Edge 沒有開著的視窗時，會開一個最小化視窗來放。需要 Edge 在背景執行（Edge 設定 →「系統與效能」→「關閉 Microsoft Edge 時繼續執行背景擴充功能及應用程式」），遠端需求方的頁面才能在你不在電腦前時被處理。
