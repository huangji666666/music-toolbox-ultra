package com.huangji.musictoolboxultra;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.provider.Settings;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.net.MalformedURLException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** The web UI supplies actions only. It cannot pass a URL, an installer file or a package name. */
final class UpdateBridge {
    private static final long INTERVAL = TimeUnit.HOURS.toMillis(6);
    // Serial across recreated Activities so an interrupted write cannot race its resume.
    private static final ExecutorService IO = Executors.newSingleThreadExecutor(r -> new Thread(() -> {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        r.run();
    }, "Toolbox-updates"));
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Activity activity;
    private final SharedPreferences prefs;
    private final ConnectivityManager network;
    private final PackageInfo installed;
    private final long code;
    private final File directory;
    private final UpdateTransport transport = new UpdateTransport();
    private WebMessagePort port;
    private boolean foreground, checkingPermission, resumeOnWifi, automatic;
    private volatile long generation;
    private String channel;
    private boolean wifiOnly;
    private UpdateRelease release;
    private long done, speed, checkedAt;
    private String state = "checking", title = "正在检查更新", detail = "", action = "";

    UpdateBridge(Activity activity) {
        this.activity = activity;
        network = activity.getSystemService(ConnectivityManager.class);
        prefs = activity.getSharedPreferences("android-updates", Activity.MODE_PRIVATE);
        channel = prefs.getString("channel", "stable");
        wifiOnly = prefs.getBoolean("wifiOnly", true);
        directory = UpdateProvider.directory(activity);
        try {
            installed = activity.getPackageManager().getPackageInfo(activity.getPackageName(), UpdateRelease.flags());
        } catch (PackageManager.NameNotFoundException impossible) {
            throw new IllegalStateException(impossible);
        }
        code = UpdateRelease.versionCode(installed);
    }

    void attach(WebView page) {
        detach();
        WebMessagePort[] pair = page.createWebMessageChannel();
        port = pair[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort source, WebMessage message) {
                if (port != pair[0] || !foreground || !page.isShown()) return;
                String body = message.getData();
                if (body == null || body.length() > 512) return;
                try {
                    command(new JSONObject(body));
                } catch (JSONException ignored) {
                    // Invalid protocol messages never change state.
                }
            }
        });
        page.postWebMessage(new WebMessage("ultra:updates", new WebMessagePort[]{pair[1]}), Uri.parse(LocalSite.HOME));
        if (foreground) check(false);
    }

    void detach() {
        generation++;
        if (port != null) port.close();
        port = null;
        checkedAt = 0;
        checkingPermission = resumeOnWifi = false;
    }

    void destroy() {
        foreground = false;
        detach();
    }

    void pause() {
        foreground = false;
        if (state.equals("downloading")) {
            resumeOnWifi = true;
            pauseDownload(false);
        }
    }

    void resume() {
        if (foreground && !checkingPermission && !state.equals("installing")) return;
        foreground = true;
        if (port == null) return;
        if (checkingPermission) {
            checkingPermission = false;
            if (activity.getPackageManager().canRequestPackageInstalls()) verifyForInstall();
            else permission();
        } else if (state.equals("installing")) {
            ready();
        } else if (resumeOnWifi && unmeteredWifi()) {
            resumeOnWifi = false;
            download(true);
        } else if (state.equals("offline") && online()) {
            check(false);
        } else if (state.equals("available") && autoEligible()) {
            download(true);
        } else if (checkedAt == 0 || (!busy() && !state.equals("paused") &&
                System.currentTimeMillis() - checkedAt >= INTERVAL)) {
            check(false);
        } else {
            send();
        }
    }

    private boolean busy() {
        return state.equals("checking") || state.equals("downloading") ||
                state.equals("verifying") || state.equals("installing") || checkingPermission;
    }

    private void command(JSONObject message) throws JSONException {
        switch (message.getString("action")) {
            case "status": send(); return;
            case "check": if (!busy()) check(true); return;
            case "settings":
                String selected = message.optString("channel", channel);
                if (!selected.equals("stable") && !selected.equals("beta")) return;
                if (!selected.equals(channel) && busy() && !state.equals("checking")) { send(); return; }
                wifiOnly = message.optBoolean("wifiOnly", wifiOnly);
                prefs.edit().putBoolean("wifiOnly", wifiOnly).putString("channel", selected).apply();
                if (!selected.equals(channel)) {
                    channel = selected;
                    release = null;
                    resumeOnWifi = false;
                    check(true);
                } else if (!wifiOnly && automatic && state.equals("downloading")) {
                    pauseDownload(true);
                } else if (state.equals("available") && autoEligible()) {
                    download(true);
                } else send();
                return;
            case "pause":
                if (state.equals("downloading")) pauseDownload(true);
                return;
            case "cancel":
                if (state.equals("paused") || state.equals("downloading")) {
                    UpdateRelease old = release;
                    generation++;
                    resumeOnWifi = false;
                    blockAuto();
                    IO.execute(() -> deleteFiles(old.digest));
                    done = 0;
                    available("已取消下载");
                }
                return;
            case "download":
            case "resume":
                if (release == null || (!action.equals("download") && !action.equals("resume"))) return;
                if (network.isActiveNetworkMetered()) {
                    UpdateRelease selectedRelease = release;
                    new AlertDialog.Builder(activity).setTitle("使用当前网络下载？")
                            .setMessage("当前网络按流量计费，安装包约 " + ((release.bytes + 999999) / 1000000) + " MB。")
                            .setPositiveButton("继续下载", (dialog, which) -> {
                                if (release == selectedRelease && foreground && !busy()) download(false);
                            }).setNegativeButton("取消", null).show();
                } else download(false);
                return;
            case "install":
                if (release != null && action.equals("install")) verifyForInstall();
                return;
            default: return;
        }
    }

    private boolean online() {
        Network active = network.getActiveNetwork();
        if (active == null) return false;
        NetworkCapabilities caps = network.getNetworkCapabilities(active);
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    private boolean unmeteredWifi() {
        Network active = network.getActiveNetwork();
        if (active == null) return false;
        NetworkCapabilities caps = network.getNetworkCapabilities(active);
        return caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
    }

    private boolean autoEligible() {
        return foreground && release != null && wifiOnly && unmeteredWifi() &&
                !release.digest.equals(prefs.getString("hold", ""));
    }

    private void blockAuto() {
        prefs.edit().putString("hold", release.digest).apply();
    }

    private void post(long job, Runnable result) {
        main.post(() -> {
            if (job == generation && port != null) result.run();
        });
    }

    private void check(boolean force) {
        long job = ++generation;
        String requested = channel;
        checkedAt = System.currentTimeMillis();
        done = 0;
        change("checking", "正在检查更新", "正在核对 GitHub 发行版本", "");
        IO.execute(() -> {
            try {
                Files.createDirectories(directory.toPath());
                if (prefs.getLong("installed", 0) != code) {
                    cleanExcept("");
                    prefs.edit().putLong("installed", code).remove("hold").apply();
                }
                File cache = new File(directory, requested + ".json");
                long modified = cache.lastModified(), age = System.currentTimeMillis() - modified;
                boolean fresh = !force && modified > 0 && age >= 0 && age < INTERVAL;
                boolean offline = !online();
                UpdateRelease info = null;
                if ((fresh || offline) && cache.isFile() && cache.length() <= UpdateTransport.MAX_MANIFEST) {
                    try {
                        info = new UpdateRelease(new String(Files.readAllBytes(cache.toPath()), StandardCharsets.UTF_8),
                                requested, installed.packageName, code);
                    } catch (JSONException | IOException invalid) {
                        Files.deleteIfExists(cache.toPath());
                    }
                }
                if (offline && (info == null || info.code <= code)) {
                    post(job, () -> change("offline", "离线使用中", "连接网络后可重新检查", "check"));
                    return;
                }
                if (info == null) {
                    String body = transport.manifest(requested);
                    info = new UpdateRelease(body, requested, installed.packageName, code);
                    if (generation != job) return;
                    File temp = new File(directory, requested + ".tmp");
                    Files.write(temp.toPath(), body.getBytes(StandardCharsets.UTF_8));
                    Files.move(temp.toPath(), cache.toPath(), StandardCopyOption.REPLACE_EXISTING);
                    modified = cache.lastModified();
                }
                if (generation != job) return;
                long checked = modified;
                UpdateRelease latest = info;
                cleanExcept(latest.code > code ? latest.digest : "");
                boolean complete = file(latest, ".apk").length() == latest.bytes;
                long received = Math.min(file(latest, ".partial.apk").length(), latest.bytes);
                post(job, () -> {
                    checkedAt = checked;
                    release = latest;
                    if (latest.code == code) {
                        change("latest", "已是最新版本", "当前渠道暂无新版", "check");
                    } else if (latest.code < code) {
                        change("ahead", "保留当前版本", "设备上的版本较新，无需降级", "check");
                    } else if (latest.minSdk > Build.VERSION.SDK_INT) {
                        change("error", "当前系统暂不支持新版", "请保留当前版本", "check");
                    } else if (!latest.sameSigner(installed)) {
                        change("error", "安装包签名不兼容", "请先备份数据，再向开发者确认安装方式", "check");
                    } else if (complete) {
                        ready();
                    } else if (offline) {
                        done = received;
                        change("offline", "离线使用中", "联网后可继续更新", "check");
                    } else if (autoEligible()) {
                        download(true);
                    } else if (received > 0) {
                        done = received;
                        change("paused", "下载已暂停", "可继续下载或取消", "resume");
                    } else {
                        available(wifiOnly && !unmeteredWifi() ? "连接免费 Wi-Fi 后可自动下载" : "可下载并安装新版");
                    }
                });
            } catch (UpdateTransport.Missing e) {
                post(job, () -> change("error", "暂无发行文件", "GitHub 上还没有这个渠道的安装包", "check"));
            } catch (JSONException | MalformedURLException badData) {
                post(job, () -> change("error", "版本信息异常", "未能确认安装包，稍后可重试", "check"));
            } catch (IOException | RuntimeException failure) {
                post(job, () -> change("error", "检查更新失败", "无法获取 GitHub 版本信息，请重试", "check"));
            }
        });
    }

    private File file(UpdateRelease item, String suffix) {
        return new File(directory, item.digest + suffix);
    }

    private void cleanExcept(String digest) throws IOException {
        File[] files = directory.listFiles();
        if (files == null) return;
        for (File file : files) {
            String name = file.getName();
            if (name.matches("[a-f0-9]{64}\\.(?:partial\\.apk|apk|etag)") && !name.startsWith(digest + ".")) {
                Files.deleteIfExists(file.toPath());
            }
        }
    }

    private void deleteFiles(String digest) {
        for (String suffix : new String[]{".apk", ".partial.apk", ".etag"}) {
            try {
                Files.deleteIfExists(new File(directory, digest + suffix).toPath());
            } catch (IOException ignored) {
                // Not installed; obsolete cache files are removed again at the next check.
            }
        }
    }

    private void pauseDownload(boolean byUser) {
        generation++;
        if (byUser) {
            blockAuto();
            resumeOnWifi = false;
        }
        change("paused", "下载已暂停", "已保留下载进度", "resume");
    }

    private void download(boolean auto) {
        automatic = auto;
        resumeOnWifi = false;
        UpdateRelease item = release;
        long job = ++generation;
        boolean avoidMetered = auto || !network.isActiveNetworkMetered();
        change("downloading", "正在下载新版", "可收起面板，继续使用工具箱", "pause");
        IO.execute(() -> {
            if (job != generation) return;
            File partial = file(item, ".partial.apk"), tag = file(item, ".etag");
            try {
                Files.createDirectories(directory.toPath());
                boolean complete = transport.download(item.url, item.bytes, partial, tag, new UpdateTransport.Progress() {
                    long tick, previous;
                    @Override public boolean accept(long received) {
                        if (job != generation) return false;
                        long now = SystemClock.elapsedRealtime();
                        if (tick == 0 || now - tick >= 250 || received == item.bytes) {
                            if ((auto && !unmeteredWifi()) || (avoidMetered && network.isActiveNetworkMetered())) {
                                post(job, () -> pauseDownload(false));
                                return false;
                            }
                            long rate = tick == 0 ? 0 : Math.max(0, received - previous) * 1000 / Math.max(1, now - tick);
                            previous = received;
                            tick = now;
                            post(job, () -> {
                                done = received;
                                speed = rate;
                                send();
                            });
                        }
                        return true;
                    }
                });
                if (!complete || generation != job) return;
                post(job, () -> change("verifying", "正在校验安装包", "核对版本、文件完整性与签名", ""));
                verify(job, item, partial, false);
            } catch (IOException | RuntimeException failure) {
                post(job, () -> {
                    blockAuto();
                    change("error", "下载中断", "请检查网络与剩余空间，稍后可重试", "resume");
                });
            }
        });
    }

    private void verifyForInstall() {
        UpdateRelease item = release;
        long job = ++generation;
        change("verifying", "正在确认安装包", "签名及版本校验成功后将打开系统安装界面", "");
        IO.execute(() -> verify(job, item, file(item, ".apk"), true));
    }

    private void verify(long job, UpdateRelease item, File path, boolean install) {
        boolean valid = false;
        try {
            if (job != generation) return;
            if (item.matches(path, activity.getPackageManager(), installed)) {
                if (!install) {
                    Files.deleteIfExists(file(item, ".etag").toPath());
                    Files.move(path.toPath(), file(item, ".apk").toPath(), StandardCopyOption.REPLACE_EXISTING);
                }
                valid = true;
            }
        } catch (IOException | RuntimeException ignored) {
            // A missing, malformed or invalid package must never reach the system installer.
        }
        if (!valid) {
            deleteFiles(item.digest);
            post(job, () -> {
                done = 0;
                blockAuto();
                change("error", "安装包校验失败", "已停止安装，请重新下载", "download");
            });
        } else post(job, () -> {
            if (install && foreground) openInstaller();
            else ready();
        });
    }

    private void available(String message) {
        change("available", "发现新版本", message, "download");
    }

    private void ready() {
        done = release.bytes;
        change("ready", "新版已准备好", "点按安装，由系统确认更新", "install");
    }

    private void permission() {
        change("permission", "请允许此来源安装应用", "授权后返回这里继续安装", "install");
    }

    private void openInstaller() {
        try {
            if (!activity.getPackageManager().canRequestPackageInstalls()) {
                permission();
                checkingPermission = true;
                activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName())));
                return;
            }
            Intent installer = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(UpdateProvider.uri(activity, release.digest), UpdateProvider.MIME)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            change("installing", "等待系统安装", "请在安装界面确认更新", "");
            activity.startActivity(installer);
        } catch (ActivityNotFoundException | SecurityException failure) {
            checkingPermission = false;
            change("error", "无法打开安装界面", "请检查此来源的安装权限", "install");
        }
    }

    private void change(String next, String message, String description, String control) {
        state = next;
        title = message;
        detail = description;
        action = control;
        speed = 0;
        send();
    }

    private void send() {
        if (port == null) return;
        try {
            boolean newer = release != null && release.code > code;
            long total = newer ? release.bytes : 0;
            JSONObject data = new JSONObject()
                    .put("state", state).put("title", title).put("detail", detail).put("action", action)
                    .put("channel", channel).put("wifiOnly", wifiOnly).put("metered", network.isActiveNetworkMetered())
                    .put("current", installed.versionName).put("currentCode", code)
                    .put("version", release == null ? installed.versionName : release.version)
                    .put("versionCode", release == null ? code : release.code)
                    .put("done", done).put("total", total).put("progress", total > 0 ? 100 * done / total : 0)
                    .put("speed", speed).put("eta", speed > 0 ? (total - done + speed - 1) / speed : -1)
                    .put("history", newer ? release.changes : new org.json.JSONArray())
                    .put("count", newer ? release.changes.length() : 0);
            port.postMessage(new WebMessage(data.toString()));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
