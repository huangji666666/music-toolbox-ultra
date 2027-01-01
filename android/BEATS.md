# 节拍器 · Android 原生播放

打开「设置 → 安卓音频与后台播放 → 低延迟节拍（试用）」，使用采样音色并将混响调到 0。点击播放后由 Android 的 AAudio 输出。默认仍使用网页音频。原生设备无法启动、使用合成引擎或混响时，会提示切回兼容播放；这时请保持应用在前台。

勾选「后台节拍」会同时打开低延迟节拍。允许通知后，点播放即可在锁屏或通知栏暂停、继续、结束。后台播放仅限节拍器、渐速训练和节奏编排。拒绝通知、关闭应用通知或禁用节拍器通知渠道时，仅在前台播放。进入后台时麦克风仍会释放。发生临时音频焦点中断或耳机拔出时，后台播放暂停，用户手动继续；永久失去焦点、结束播放、移除任务或页面销毁时结束会话。

高级渐速训练有明确起点和目标，Android 16 QPR2（API 36.1）及以上在系统允许时请求实时进度通知。普通节拍、无明确目标的训练、暂停以及不支持实时通知的设备使用媒体控制。系统与厂商决定状态栏是否显示实时卡片。参考 [Android Live Updates](https://developer.android.com/develop/ui/views/notifications/live-update)。

## 音频路径

1. APK 在已验证的本地文档上建立独立消息端口。网页原有的音色加载、拍号分组、Swing、四轨网格、自定义重音、八轨编排及渐速设置提供事件。每个事件包含主拍内的时间、音色索引与力度。以主拍计时，2/2 的 120 BPM 仍是每秒两拍。
2. `src/main/res/raw/beat_program.js` 将已加载的音色按原音头裁剪、变调、淡出和叠层规则离线渲染为单声道 PCM16。每种音色在同一份乐谱中仅传一次；切音色时旧乐谱继续播放，下一份在下一拍生效。
3. `BeatNative.Program` 在工作线程验证数据、解码样本。C++17 的 `src/main/cpp/BeatClock.h` 以设备采样帧作为时间基准；保留小数帧，混音回调内无需文件、Java、UI、锁或内存分配。平台层 `BeatNative.cpp` 请求 AAudio 低延迟模式并适配实际采样率。Android 通过 `beat.gradle` 调用 NDK Clang 构建四种 ABI，ELF 段以 16 KiB 对齐。
4. `BeatService` 统一管理焦点、后台服务、媒体会话与唤醒锁。可视化使用设备位置快照，动画和通知均不驱动下一拍。调试版可查看 `window.UltraBeat.active`、`.background`、`.paused`、`.position`。检查 `position.serial` 持续增长、`rate` 及 `underruns`，不要只看播放图标。

## 验证

在版本根目录运行，准备 C++17 编译器、Node、Playwright 和 Chromium：

```powershell
g++ -std=c++17 -O2 -pthread tools/qa_beat42.cpp -o "$env:TEMP/qa_beat42.exe"
& "$env:TEMP/qa_beat42.exe"
node tools/build_site.mjs
node tools/qa_beat42.cjs
```

C++ 测试使用 44.1 和 48 kHz，覆盖 2/2、7 拍循环、Swing、叠音、重采样、换音色时旧音拖尾、静音、升降速、暂停与并发换谱。浏览器测试通过实际网页和消息端口验证生成的 PCM、事件、视觉同步、控制与回退。物理输出延迟要在真机上测量：内置扬声器、有线耳机和蓝牙分别录制回环或外部参考信号，比较首拍时间与连续拍点间隔；再检查来电、锁屏、通知拒绝以及恢复前台的控制状态。
