# 安卓更新 · GitHub Releases

点右上角灯泡查看当前版本、跨版本更新内容和下载进度。默认使用稳定版，首次打开检查 GitHub，6 小时内复用当前渠道最近一次成功检查的清单。手动检查可立即刷新。安装包不会写入网页的离线缓存。

非计费 Wi-Fi 下默认自动下载，可在灯泡内关闭。切到后台会暂停下载，回前台后在非计费 Wi-Fi 下续传。手动暂停、取消或传输失败后需点按继续或下载。只有服务端返回匹配的强 ETag 和精确字节区间，才会追加到临时文件；否则重新下载。下载完成后点击安装，根据系统提示允许该来源并确认。取消安装后可再次点按安装。

## 用长期密钥签名

首次公开发行前准备长期发布密钥及离线备份。稳定版与体验版共用包名和签名。两个渠道都要使用高于已发布构建的 `versionCode`。曾装过测试证书包的设备请先导出数据并检查备份，再卸载旧包并改用正式签名。

1. 在 `android/version.properties` 设置新版本和版本码。在本文末尾按“安卓版本 13.5.42”的格式写对应的二级标题和更新列表，供安装器读取。按[本机构建步骤](README.md#在本机构建)验收这个提交。
2. 从同一提交生成正式包。在版本根目录用 PowerShell 运行以下命令。`MTU_KEYSTORE` 是本机密钥库的文件路径，`MTU_ALIAS` 是签名别名。口令由签名工具交互询问。

```powershell
.\android\gradlew.bat -p android assembleRelease
if ($LASTEXITCODE) { throw '构建失败' }
$tools = Join-Path $env:ANDROID_HOME 'build-tools/37.0.0'
$files = @(Get-ChildItem android/build/outputs/apk/release -Filter '*-unsigned.apk')
if ($files.Count -ne 1) { throw '需要一个未签名的正式 APK' }
$apk = 'android/build/outputs/apk/release/signed.apk'
& "$tools/zipalign.exe" -c -P 16 4 $files[0].FullName
if ($LASTEXITCODE) { throw 'APK 对齐检查失败' }
& "$tools/apksigner.bat" sign --ks $env:MTU_KEYSTORE --ks-key-alias $env:MTU_ALIAS --out $apk $files[0].FullName
if ($LASTEXITCODE) { throw '签名失败' }
& "$tools/apksigner.bat" verify --verbose $apk
if ($LASTEXITCODE) { throw '签名校验失败' }
node tools/qa_android_update.mjs --apk $apk --changelog android/UPDATES.md
```

3. 确认更新传输测试和签名通过。[Android Gradle 插件已负责对齐](https://developer.android.com/tools/zipalign)，签名后不要再改动 APK。

## 为一个渠道生成附件

在同一个 PowerShell 窗口运行。选择 `stable` 或 `beta`。设置渠道变量，然后执行对应命令：

```powershell
$channel = 'stable'
# 首次发布该渠道
node tools/build_android_update.mjs --apk $apk --channel $channel --changelog android/UPDATES.md
```

**后续版本**先从该渠道上次正式发布的附件取回 `android-update.json`，保存到 `android/build/previous/<渠道>/`。先设置 `$channel`，再用下列命令代替首次发布命令：

```powershell
node tools/build_android_update.mjs --apk $apk --channel $channel --changelog android/UPDATES.md --previous "android/build/previous/$channel/android-update.json"
```

命令输出 `tag`、`artifact` 和 `manifest`。安装包和清单位于 `android/build/distributions/<渠道>/`。脚本从已签名包读取版本码、最低系统要求和证书。提供前版清单时，它会核对签名、渠道和历史版本顺序。日历日期默认取 UTC 当天，可用 `--date YYYY-MM-DD` 指定。

## 发布和撤回

在 `huangji666666/music-toolbox-ultra` 创建 GitHub Release 草稿。使用脚本输出的唯一标签，把 `artifact` 和 `manifest` 按原文件名一并上传。先核对清单中的下载地址与标签、APK 文件名完全一致，再按渠道发布。

- **稳定版**。发布为 Latest。应用通过 [Latest 附件地址](https://github.com/huangji666666/music-toolbox-ultra/releases/latest/download/android-update.json)读取清单。网页单独发版时保留安卓的 Latest。
- **体验版**。发布为预发布版。确认 APK 能访问，再把同一份清单作为 `android-update.json` 更新到固定的 `android-beta` 预发布标签。这个标签只提供清单，清单指向版本专用标签下的 APK。若仓库启用了[不可变发行版](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)，固定标签上的附件无法替换，当前体验版渠道不能持续更新。此时只发布稳定版。
- **验收**。用上一版正式签名设备检查下载、暂停续传、安装确认和本地数据保留。再点检查更新，确认不重复下载安装包。
- **撤回**。若版本有问题，先把稳定版 Latest 或体验版清单切回可用版本，新检查将不再推荐问题包。已有缓存的设备可能在 6 小时内仍看到旧提示，可手动检查更新。已安装的设备不自动降级。使用更高版本码发布修复包，更新记录应包含被撤回的版本。

## 应用接口

`UpdateBridge(Activity)` 在受信任的本地主页加载后调用 `attach(WebView)`；离开文档时调用 `detach()`，前后台调用 `resume()` / `pause()`，结束调用 `destroy()`。清单声明 `INTERNET`、`ACCESS_NETWORK_STATE`、`REQUEST_INSTALL_PACKAGES`，并在 application 下注册：

```xml
<provider android:name=".UpdateProvider" android:authorities="${applicationId}.updates" android:exported="false" android:grantUriPermissions="true" />
```

本地页面接收 `data === "ultra:updates"` 的唯一消息端口，消息体为 JSON 字符串。页面发送 `{action:"check"}` 等指令，可选 `status`、`download`、`pause`、`resume`、`cancel`、`install`，或 `{action:"settings",channel:"stable"|"beta",wifiOnly:true|false}`。计费网络由原生弹窗确认。网页不能指定地址、文件或包名。

原生返回完整快照：`state`（checking / latest / ahead / available / downloading / paused / verifying / ready / installing / permission / offline / error）、`title`、`detail`、`action`（主操作，空表示无操作）、`channel`、`wifiOnly`、`metered`、`current`、`currentCode`、`version`、`versionCode`、`done` 与 `total`（字节）、`progress`（百分比）、`speed`（字节/秒）、`eta`（秒，未知为 -1），以及 `count` 和 `history`（仅较新的安卓版本，按版本码倒序，每项含 version、versionCode、date、notes 字符串数组）。展示日志请用纯文本。

## 安卓版本 13.5.45

- 表针独立绘制，减轻小幅反复摆动，静音后柔和回正。
- 纯按键模式从第 1 弦开始，七弦和八弦按弦号逐行排列。
- 原生和网页录音最长 60 秒，自己决定换弦与结束时间。
- 反馈包按本地时分秒命名，可选择邮箱应用，核对收件人与附件后发送。

## 安卓版本 13.5.44

- 调音器默认自动适应轻弹、延音和环境底噪，降低短暂磕碰的干扰。
- 换弦时确认新音再移动表针，过滤短暂倍频与半频。
- 优化高刷新率屏幕上的表针过渡，诊断报告补充实际麦克风信息。
- 反馈录音支持响度补偿试听，导出仍保留原始音量。

## 安卓版本 13.5.43

- 解决小屏弦号错位和半音交界表针摆动，静音时沿指针显示流光。
- 在设置中直接录制逐弦样本，试听和对比算法，导出带问题描述的本地反馈包。
- 首次启动使用日间主题，优化状态栏衔接和高刷新率显示。
- 默认启用原生调音、低延迟节拍和后台播放，保留手动关闭的选择。
- 原生节拍在输出供不及时自动调整缓冲，减少断音。

## 安卓版本 13.5.42

- 首次欢迎动画自动收进灯泡，再次打开直达调音器。外观可跟随系统。
- 灯泡整合版本记录、赞助、联系反馈与乐理贴士。日夜模式均使用独立底色和柔光边缘，点背景收起。
- 修正强泛音误判，改善低音衰减时的读数。
- 新增 GitHub 安装包更新、跨版本日志、断点续传和安装前签名校验。
- 新增原生调音和低延迟节拍开关，支持 ARM 与 x86 的 32 位和 64 位设备。
- 允许后台节拍后，可通过系统媒体控件暂停、继续或结束播放。
- 支持导出和恢复本机数据，反馈时可选附设备和音频信息。
