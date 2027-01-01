# 原生调音与节拍

安卓版在**设置 → 安卓音频与后台播放**中提供三个开关，默认开启，保留用户手动选择。网页和单文件版使用 Web Audio，发布包不含原生音频库。

- **原生调音**：首次在调音器轻点启用麦克风。授权后，应用先关闭网页输入，再用 Android `AudioRecord` 和 Rust 分析单音。设备无法启动原生采集时，调音器切回网页输入。切换页面或退到后台时释放麦克风。视唱和录音练习继续使用网页音频流。
- **低延迟节拍**：选择采样音色并关闭混响。普通节拍、渐速训练和节奏编排共用 AAudio 的采样时钟。输出缓冲从两个突发块起步。检测到新的欠载时，控制线程按设备报告的块大小增加一级缓冲，直到稳定或达到设备容量。切换合成音色、启用混响或输出设备不支持时，使用兼容节拍器，需保持前台播放。
- **后台节拍**：同时开启低延迟节拍。允许通知后，可从系统媒体控件暂停、继续或结束。禁用应用通知或节拍器通知频道时，离开应用就停止播放。支持实时通知的设备可在高级渐速训练中显示进度，具体位置由系统决定。

## 从音高候选到显示

网页和原生调音共用 Tuner.processReading。标准原声自动模式把检测器的 RMS 初筛值从 0.0012 调到 0.0006。后续门限根据非周期背景、置信度和最近三次采纳的乐音强度变化。换弦不沿用上一弦的强度；连续底噪可以抬高门限，零星冲击不参与上调。应用内的输入增益在分析窗之间保持不变，设备或系统语音增强可能另有处理。

默认快档先确认新音，再改变表针目标。连续滑音按相邻步长跟踪；慢档用高置信度直通和大跨度确认。动画按显示时钟更新，单帧积分最多 20 ms。反馈包的 gainMode 表示门限模式，gain 才是应用分析使用的幅度乘数。试听补偿独立计算，不写入分析器或原始录音。

## 采样对齐

从开发者工具导出的 WAV 来自调音器正在使用的输入。网页从 Web Audio 输入节点分接，在应用增益前量化为 PCM16；安卓原生调音从同一个 AudioRecord 读取 PCM16，设备可能已经应用降噪等处理。采样率以 WAV 文件头为准。

- 从 13.5.45 起，整次录音最多 60 秒，以实际录下的样本数计。逐弦录制可选起始弦，弹完制音后点「下一弦」，等新弦号出现再弹。只录一根弦直接点「结束」。自由录制不划分弦段。
- report.json 的 guide.step 为 0。逐弦录制另有 guide.marks，按顺序记录每根已录琴弦的 number 和首个样本的 wavOffset。区间到下一个标记前或文件末尾为止，暂停续录不换弦。旧包仍按 guide.step 为 1 或 2 的等长时段回读。
- audio.json 中每段从 wavOffset 开始，单位为单声道采样点。安卓 sampleStart 是输入流中的首个采样序号，length 是写入 WAV 的长度。暂停不写入静音。input 和 finalInput 报告路由类别和可取得的系统音效。
- pitch.csv 中的 wavEndSample 是安卓分析窗口在 WAV 内的右开端点，等于 wavOffset + sampleEnd − sampleStart。readMs、analyzedMs 和 postedMs 使用原生单调时钟；receivedMs 使用网页时钟。ageLowerBoundMs 只累计同一时钟内已知的时差。原生输入缓冲与跨进程时间应另测。valid 表示候选通过本帧门限，accepted 表示被采纳；旧版没有记录采纳状态。gate、noiseFloor 和 rms 都用线性幅度。
- animation.csv 记录实际运行指针更新的网页时刻和目标角度，ms 按录制分段累计。audio.json 的 frameWindows 是 Android 窗口绘制统计，包括超时帧和漏报数。两者分开分析。comparison.csv 使用同一批音频窗口，分别运行网页的标准与宽音域周期估计器。

「导出 ZIP」按本地时间命名为 `MTU-Diagnostic-YYYY-MM-DD_HH-mm-ss.zip`。「邮件反馈」可把同一份文件交给邮件应用，请核对收件地址 1751289020@qq.com 和 ZIP 附件后再发送。网页的「写邮件」只预填收件人和邮件内容，需手动附上已导出的 ZIP。请先确认录音中没有私人对话，设备与系统信息按勾选附上。

## 移植接口

[ultra_pitch.h](include/ultra_pitch.h) 定义 C 接口。宿主在同一分析线程上创建检测器、传入单声道 PCM16、读取结果并销毁检测器。输入采样率为 16,000 至 192,000 Hz，每次传入 1 至 4,096 帧。处理成功时检查 `valid`，静音时为 0。Android 依次尝试 48 和 44.1 kHz。界面只接收频率、置信度、信号强度和采样率，音名、调弦、变调夹和指针沿用原逻辑。

[BeatClock.h](../android/src/main/cpp/BeatClock.h) 用 C++17 实现节拍时钟。事件时间以主拍为单位。2/2 的 120 BPM 每秒触发两个主拍。控制线程提交新乐谱，音频回调在下一拍换谱，旧采样播放完尾音后由控制线程回收。AAudio 和 JNI 适配位于 [BeatNative.cpp](../android/src/main/cpp/BeatNative.cpp)。

## 回归检查

在版本根目录运行。需要 Rust、C++17 编译器、Playwright 与 Chromium。先生成 `dist`，再运行节拍桥接测试。

```sh
cargo test --frozen --release --manifest-path music-core/Cargo.toml
node tools/qa_pitch42.cjs
node tools/qa_pitch42_bridge.cjs
node tools/qa_beat42.cjs
c++ -std=c++17 -O2 -pthread tools/qa_beat42.cpp -o beat-tests
./beat-tests
```

`qa_pitch42.cjs` 将同一段合成 PCM 分别送入 Rust 和 Web Audio，以合成频率作为真值。44.1 和 48 kHz 各跑 YIN、混合检测两种模式，共 472 组。A0–C8 纯音误差上限为 1 音分，强二、三次泛音及衰减音上限为 2 音分；静音、噪声和直流输入应无读数。输出的 `maxWebErrorCents` 和 `maxErrorCents` 分别记录网页与 Rust 的最大误差。传入上一版的 `index.html` 路径可对比旧版，`referenceOutOfTolerance` 为网页超差或误报数。

节拍测试直接检查立体声输出缓冲区的起音帧。两项测试都不包含手机麦克风、扬声器或蓝牙链路的物理延迟。真机验收还应检查拔耳机、来电、锁屏、通知权限和麦克风权限变化。
