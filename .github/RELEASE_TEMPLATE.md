## 发布摘要

CueUp 2.7.33 修复了 Windows 更新时可能重复下载完整安装包的问题，也修复了 Windows 和 macOS 更新窗口中中文发布说明缺失的问题。安装 2.7.33 后，这些改进将在下次更新时生效。

## 新增功能

- 更新窗口现在支持显示中文表格中的逐项说明和重要提示。即使发布说明只有摘要，也能直接阅读。

## 改进

- Windows 会根据已安装版本查找对应的增量更新文件。缺少旧安装包或增量更新文件时，仍可下载完整安装包。

## 修复

- 修复 Windows 查找旧版增量更新文件时误用新版提交编号，导致下载地址失效的问题。
- 修复 Windows 无法加载带提交编号的发布说明、读取失败时仍显示旧版内容的问题。
- 修复 macOS 更新窗口遗漏中文摘要和自定义章节的问题。

## 技术变更

- Windows 按完整的 GitHub 发布标签获取更新说明。缺少标签时，仅在最新发布版本与目标版本一致时显示其说明。

## 下载

- Apple Silicon Mac（M 系列）请选择 `CueUp-2.7.33-arm64.dmg`。
- Intel Mac 请选择 `CueUp-2.7.33.dmg`。
- Windows x64 请选择安装版 `CueUp-Setup-2.7.33.exe` 或便携版 `CueUp.2.7.33.exe`。

macOS 构建使用 ad-hoc 签名，安装说明见附件 `INSTALL-UNSIGNED-MACOS.txt`。Windows 构建未使用 Authenticode 签名。
