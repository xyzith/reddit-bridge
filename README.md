# reddit-bridge

reddit 已停掉 RSS、也不再開放 API 申請，程式沒辦法直接讀 reddit。reddit-bridge 讓 Claude 透過使用者自己在 Edge 打開的頁面讀 reddit：

- **daemon**（`daemon/`）：跑在 WSL 的 `127.0.0.1:51738`，接收 Edge extension 存下來的頁面，寫進 `~/.local/state/reddit-inbox`，並以 MCP 提供給 Claude Code。
- **extension**（`extension/`）：Edge MV3 擴充功能，把使用者打開的 reddit 頁面轉成 markdown 送給 daemon。

每一次開頁都由使用者觸發（按鍵或點圖示），daemon 與 extension 都不會自己抓 reddit。

需求：Windows + WSL2（Ubuntu）、Windows 上的 Edge、WSL 裡的 Node 24 以上與 Claude Code。

```bash
git clone git@github.com:xyzith/reddit-bridge.git
cd reddit-bridge
```

以下指令都在 repo 根目錄執行。

## Daemon

### 安裝

```bash
npm install

# 共用 secret（extension 的 secret.js 要放同一串）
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

### 接上 Claude Code

```bash
claude mcp add -s user --transport http reddit-bridge http://127.0.0.1:51738/mcp \
  --header "X-Auth: $(cat ~/.config/reddit-bridge/secret)"
```

`-s user` 讓所有專案都能用；省略則只加在目前目錄（預設 scope 是 `local`）。

### 環境變數

| 變數 | 預設 |
| --- | --- |
| `REDDIT_INBOX_DIR` | `~/.local/state/reddit-inbox` |
| `REDDIT_BRIDGE_SECRET`（secret 檔路徑） | `~/.config/reddit-bridge/secret` |
| `REDDIT_BRIDGE_PORT` | `51738` |

### MCP tools

| tool | 用途 |
| --- | --- |
| `start_research {question, query, sub?}` | 建立研究 job，把 reddit 搜尋頁排進佇列，請使用者按 Alt+N |
| `queue_pages {job, urls[1..10]}` | 把 reddit 網址（限 `https://www.reddit.com/`）加進 job 與佇列 |
| `job_status {job}` | 各頁已存／待開與檔名 |
| `list_jobs {}` | 進行中的 job 與進度 |
| `read_export {target}` | 讀最新一份符合的匯出（post id、sub、檔名或 reddit 網址） |
| `list_exports {limit?}` | 最近的匯出檔名與第一行 |
| `close_job {job}` | 關閉 job |

### HTTP（給 extension）

所有請求都要帶 `X-Auth: <secret>`，錯誤回 403。

- `POST /ext/save` `{kind, sub, id, url, title, markdown, items?, queuedUrl?}` → `{file, job?}`，上限 16MB
- `POST /ext/next` `{max?}` → `{urls, remaining}`（一次最多 10 頁）
- `POST /ext/status` `{}` → `{queued, jobs}`

### 測試

```bash
npm test
```

## Extension

### 安裝

1. 放 secret：
   ```bash
   cd extension
   cp secret.js.template secret.js
   sed -i "s/PASTE_SECRET_HERE/$(cat ~/.config/reddit-bridge/secret)/" secret.js
   ```
   `secret.js` 已在 `.gitignore`，不會進 git。少了它 service worker 會載入失敗。
2. Edge 開 `edge://extensions`，打開「開發人員模式」→「載入解壓縮」，選 WSL 裡的 `extension/` 資料夾，路徑形如
   `\\wsl.localhost\Ubuntu\home\<你的帳號>\<repo 路徑>\extension`。
3. 開 `edge://extensions/shortcuts` 確認下面四個快捷鍵都有綁上（跟別的擴充功能衝突時 Edge 會留空，要先清掉另一個的綁定）。
4. 把圖示固定到工具列：點網址列右側的 🧩 → reddit-bridge 旁的眼睛圖示「在工具列中顯示」，不然看不到佇列數字。
5. 改過 extension 的檔案後，在 `edge://extensions` 按重新載入，已開的 reddit 分頁要 F5 才會換上新的擷取腳本。

### 快捷鍵

| 按鍵 | 動作 |
| --- | --- |
| Alt+R | 存目前的 reddit 頁面（討論串或列表），頁面右下角出現綠色／紅色提示 |
| Alt+Shift+R | 存目前頁面的原始 HTML（除錯用） |
| Alt+N | 從佇列取下一批（最多 10 頁），在背景分頁開進「reddit 研究」分頁群組，載入完自動存檔 |
| Alt+W | 關掉「reddit 研究」群組裡的所有分頁 |

點工具列的 reddit-bridge 圖示等同 Alt+N。

### 工具列徽章

- 數字：佇列裡還有幾頁等著開（每分鐘向 daemon 查一次，按任何快捷鍵後也會更新）。
- 空白：佇列是空的。
- 紅色 `!`：連不到 daemon 或 secret 不對，滑鼠移到圖示上看原因。

一個 job 的頁面全部存好時會跳通知「批次完成 n/n」。

### 設定

擴充功能的「選項」只有一個開關：「瀏覽 reddit 時自動存每個討論串/列表」（預設關）。打開後，你自己瀏覽到的討論串與列表頁會在載入完自動存一份，同一分頁同一網址只存一次；不會因此開任何新頁面。
