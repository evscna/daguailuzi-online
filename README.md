# 大怪路子 · 6人异地联机完整版（支持手机“添加到主屏幕”当 App 用）

本版本已**完整打通前后端实时联机**：
- **6人异地跨网实时同步**（电信 / 联通 / 移动 / 手机 4G·5G / 海外均互通）
- **链接直进房间**：房主点「复制邀请链接」，直接发到微信群；好友点开链接、输昵称即可入座，**不用输房间号**
- **像 App 一样使用（PWA）**：iPhone Safari 点「分享 → 添加到主屏幕」，安卓 Chrome 点「安装应用 / 添加到主屏幕」，即可全屏启动
- **断线/切网/锁屏自动重连**：浏览器记住你的座位凭证，刷新或从 Wi-Fi 切到 5G 后自动回到原座位和手牌
- **人数不够自动补 AI**：凑齐 2～6 人都能随时开局

## 3分钟部署到公网（推荐 Render / Railway / Zeabur）

1. 在 GitHub 新建一个仓库，把本文件夹里的所有文件上传进去。
2. 登录 [Render](https://render.com)（或 Railway / Zeabur），选择 **New → Web Service**（或直接用自带的 `render.yaml` Blueprint）。
3. 选择你的 GitHub 仓库：
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
4. 部署完成后你会得到一个 `https://你的名字.onrender.com` 链接。
5. 把链接发到微信群，6个人点开就能开打！

## 本地局域网测试

```bash
npm install
npm start
```
浏览器打开 `http://localhost:3000`。
