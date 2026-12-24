# Dabai Mobile（预留目录）

本目录为 **Dabai 移动端（TypeScript）** 预留的独立工程位置，当前 V0 阶段暂不引入 Expo / React Native 构建与原生依赖，以保证整体骨架轻量可快速跑通。

## V1+ 接入规范
1. **统一语言**：使用 TypeScript（`strict: true`），推荐 Expo + React Native。
2. **复用后端协议**：直接对接 `backend/src/server/` 提供的同一套 REST 与单通道 SSE 接口（详见 [docs/SPEC.md](../../docs/SPEC.md)）。
3. **跨端复用**：当 `frontend/web/` 与 `frontend/mobile/` 出现稳定的共享类型与 API 客户端代码时，再在 `frontend/shared/` 按需抽离，不提前过度封装。
