# Readest (个人修改版)

基于 [readest/readest](https://github.com/readest/readest) 的个人自用分支, 相对上游的应用修改如下:

## 解锁本地功能限制

关闭纯客户端可用功能的付费墙限制, 无需订阅或购买即可使用:

- 第三方云同步 (WebDAV / Google Drive / S3 等)
- 离线 TTS 音频缓存下载
- Audiobookshelf 离线下载
- Anki 导出, 导入与同步
- Nearby BookDrop 局域网受信任设备配对
- 自定义翻译源 (自备 OpenAI 兼容 LLM / DeepL API Key)

## 移除遥测与监控

- 移除 PostHog 行为分析, 遥测弹窗及相关设置项
- 移除 Sentry 崩溃上报与错误追踪 (前端 / Rust / Android / iOS)

## 阅读器与交互优化

- 侧边栏新增 "图片" 选项卡, 集中浏览当前书籍内的所有图片 (支持 EPUB / CBZ / MOBI / KF8 / FB2 / Markdown / HTML)
- 优化图片查看器触屏手势, 支持左右滑动切图, 下滑关闭, 双击缩放及双指缩放平移
- 支持 Windows 触屏/触控笔拖动窗口, 修复高分屏下的拖动抽搐与位移偏差
- TTS 朗读支持章节与逐句自动识别多语种并自动切换对应语种音色, 可在朗读设置中开关
- 自定义 TTS 服务新增腾讯云 TTS 支持 (TC3-HMAC-SHA256 签名, 字幕时间戳逐词高亮, 长句自动分片与自定义 VoiceType)

## 许可证

遵循上游项目许可证, 详见 [LICENSE](LICENSE)
