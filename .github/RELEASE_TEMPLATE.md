## 发布摘要

CueUp 2.7.38 精简初始设置的语音识别步骤，并修复 QCLOUD 模型显示和密钥保存校验。

## 新增功能

- 通用、Sales、FDE 和自定义模式继续支持 R2 自动建议。选定 QCLOUD 后，会中发言可触发一次自动生成。

## 改进

- 初始设置移除本地 Whisper 模型选择。已有 Whisper 用户可切换到 SenseVoice、Doubao AUC 或 QCLOUD API，也可保留旧语音配置，先配置 AI。

## 修复

- QCLOUD 的默认聊天模型显示为 `lite32k`，与实际请求一致。
- 初始设置选择 QCLOUD 语音服务时，「保存并离开」会检查密钥。已有共享密钥无需重填；缺少密钥时提示补填并保留原语音配置。

## 技术变更

- 「放弃修改」可直接进入 AI 设置，未保存的语音配置及密钥草稿会被丢弃。

## 验证范围

- 本版离线 Electron 回归覆盖旧 Whisper 配置切换、QCLOUD 密钥缺失与复用、放弃修改后继续，以及重启后的配置恢复。

## 下载

- Apple Silicon Mac（M 系列）请选择 `CueUp-2.7.38-arm64.dmg`。
- Intel Mac 请选择 `CueUp-2.7.38.dmg`。
- Windows x64 请选择安装版 `CueUp-Setup-2.7.38.exe` 或便携版 `CueUp.2.7.38.exe`。

macOS 构建使用 ad-hoc 签名，安装说明见附件 `INSTALL-UNSIGNED-MACOS.txt`。Windows 构建未使用 Authenticode 签名。
