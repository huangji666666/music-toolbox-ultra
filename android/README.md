# 音乐工具箱 Ultra · Android

在 Android 8.0 及以上设备上，用文件管理器打开 APK 并确认安装。请保持系统 WebView 为较新版本。应用内置页面、音色、题库和图片，第一次启动就能离线练习。

首次欢迎动画会自动收进右上角灯泡。点灯泡可查看更新、赞助和反馈。应用从 GitHub Releases 获取安卓更新，下载后由系统确认安装。网页的离线缓存不会替换安装包里的文件。

## 调音和后台节拍

在调音表轻点**启用麦克风**，按系统提示授权。拒绝后仍可播放节拍和使用虚拟乐器。系统不再弹窗时，在手机的**应用 → 音乐工具箱 Ultra → 权限**中允许麦克风。

**设置 → 安卓音频与后台播放**中的三个开关默认开启。已有的手动选择会保留。

- **原生调音** 使用 Android 麦克风和 Rust 音高分析。离开调音器时释放输入，录音练习沿用原有采集方式。
- **低延迟节拍** 使用 AAudio 播放采样音色。合成音色或开启混响时，使用前台兼容模式。
- **后台节拍** 同时启用低延迟节拍。允许通知后，可通过系统媒体控件暂停、继续或结束。支持实时通知的系统可显示有明确目标的渐速训练进度，具体位置由设备决定。

## 录音和邮件反馈

打开 **设置 → 开发者工具 → 录制**。每根弦按自己的节奏弹奏、制音和换弦，可暂停或提前结束。一次最多录制 60 秒，暂停时间不计入录音。

试听并填写问题后，点 **邮件反馈 → 选择邮箱应用**。在邮件应用里核对收件人 `1751289020@qq.com`、主题和 ZIP 附件，再手动发送。手机没有可接收 ZIP 的邮箱应用时，点 **导出 ZIP**，在其他邮箱里添加附件。文件名按本地时间标记到秒，例如 `MTU-Diagnostic-2027-01-01_20-31-45.zip`。

附件含真实录音，分享前请检查有无私人对话。设备资料按需勾选。所选邮箱应用通过临时只读链接获取附件，链接最长有效 24 小时。过期缓存会在下次启动或分享时清理。自行导出的文件由你保管。

## 安装候选包

在 GitHub **Actions → Android candidate → Run workflow** 选择分支。成功后，从本次运行的 **Artifacts** 下载 `android-test-…`，解压出 APK。候选包保留 7 天。这个[手动工作流](../.github/workflows/android.yml)只验证候选包，网页部署仍由独立的 Pages 工作流负责。

候选包使用构建机的测试证书。不同运行生成的证书可能不同。需要连续覆盖安装时，请在同一台开发机上使用同一证书构建。切换证书前，请在**设置 → 数据与反馈 → 导出备份**中保存数据，确认备份可用后再卸载旧应用。

## 在本机构建

在版本根目录操作。准备 Node.js 24、JDK 21、Rust stable、Android SDK Platform 37.0、Build Tools 37.0.0 和 NDK 27.0.12077973。设置 `JAVA_HOME`、`ANDROID_HOME`。若已设置 `ANDROID_NDK_HOME`，指向上述 NDK 的目录。

```powershell
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android i686-linux-android
node tools/build_release.mjs --check
node tools/build_site.mjs
.\android\gradlew.bat -p android verifyLocal
node tools/qa_android_update.mjs --apk android/build/outputs/apk/local/MusicToolboxUltra-local.apk --changelog android/UPDATES.md
```

macOS 和 Linux 使用 `sh android/gradlew -p android verifyLocal`。Gradle 依赖已缓存时可加 `--offline`。`verifyLocal` 执行 Android Lint，检查签名、四种架构的节拍与音高库，并逐项比对包内资源与 `dist`。30 MB 预算只约束网页和单文件版。

- 本机安装使用 `android/build/outputs/apk/local/MusicToolboxUltra-local.apk`。这个构建关闭应用和 WebView 调试。
- 调试使用 `assembleDebug`，输出为 `android/build/outputs/apk/debug/MusicToolboxUltra-debug.apk`。
- 正式发布使用 `assembleRelease`，按[安卓发行步骤](UPDATES.md)签名并生成渠道清单。

包名为 `com.huangji.musictoolboxultra`，入口为 `.MainActivity`。安卓版本取自 [version.properties](version.properties) 的 `versionName` 和 `versionCode`。内置网页的版本取自站点 `version.json`。两个版本号可以独立递增。

## 真机验收与问题反馈

1. 在飞行模式下冷启动，系统深色时确认首次仍为白色，手动选跟随系统后再检查切换、第二次直达调音器。拒绝麦克风后播放节拍，再授权并检查音名和音分。
2. 切换横竖屏，检查刘海、键盘和手势区。展开节奏编排，按系统返回应先退出全屏。
3. 分别关闭和开启后台节拍，检查锁屏、通知控制、来电和耳机断开。切后台时调音器应释放麦克风。
4. 保存命名调弦和节奏作品。用同签名、更高版本码的包覆盖安装，确认数据保留，再检查导出和恢复。
5. 从「设置 → 开发者工具」录制，暂停再继续。在系统文件选择器先取消，再导出、导入 ZIP，核对问题描述和时长。试一次提前结束和一次完整 60 秒。检查邮件草稿的收件人与可读附件，取消选择后仍可导出。录制前后切换有线耳麦，核对两段的输入路径。Android 9 起可查询活动麦克风；只有设备提供坐标时才显示位置，单位为米，手机左下后角为原点。
6. 在高刷手机上分别测试授权弹窗关闭、熄屏恢复和全屏切换。对比「更多」中的申请刷新率、系统刷新率和录制时的指针更新率。导出时附加设备信息，可在 `device.json` 中查看最近一个统计周期内窗口绘制间隔的中位数 `frames.drawIntervalMs`。持续动画时，约 8.33 ms 对应每秒 120 帧，约 16.67 ms 对应每秒 60 帧。`frames.p95Ms` 衡量单帧耗时，不能用它换算帧率。

发现问题时，点灯泡中的**反馈问题**。写明页面、操作、预期、实际结果和复现频率。音频问题请注明耳机类型及原生开关状态。可选附加设备和音频信息，提交公开 Issue 前先检查内容。
