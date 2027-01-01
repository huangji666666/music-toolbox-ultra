package com.huangji.musictoolboxultra;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** GitHub Release transfers. Never persist the temporary CDN URL; resume from the original asset. */
final class UpdateTransport {
    static final String PATH = "/huangji666666/music-toolbox-ultra/releases/";
    static final String RELEASES = "https://github.com" + PATH;
    static final int MAX_MANIFEST = 512 * 1024;
    private static final int CHUNK = 64 * 1024;
    private final Connection connection;

    interface Connection {
        HttpURLConnection open(URL url) throws IOException;
    }

    interface Progress {
        boolean accept(long received);
    }

    static final class Missing extends IOException {
        Missing() { super("尚未找到这个渠道的发行文件"); }
    }

    UpdateTransport() {
        this(url -> (HttpURLConnection) url.openConnection());
    }

    UpdateTransport(Connection connection) {
        this.connection = connection;
    }

    static boolean allowed(URL url) {
        if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null ||
                (url.getPort() != -1 && url.getPort() != 443) || url.getRef() != null) return false;
        switch (url.getHost()) {
            case "github.com": return url.getPath().startsWith(PATH);
            case "release-assets.githubusercontent.com":
            case "objects.githubusercontent.com":
            case "github-releases.githubusercontent.com": return true;
            default: return false;
        }
    }

    private HttpURLConnection open(URL url, long start, String entity) throws IOException {
        for (int redirects = 0; redirects <= 5; redirects++) {
            if (!allowed(url)) throw new IOException("不受信任的下载来源");
            HttpURLConnection http = connection.open(url);
            boolean keep = false;
            try {
                http.setInstanceFollowRedirects(false);
                http.setConnectTimeout(7000);
                http.setReadTimeout(12000);
                http.setUseCaches(false);
                http.setRequestProperty("Cache-Control", "no-cache");
                http.setRequestProperty("Accept-Encoding", "identity");
                http.setRequestProperty("User-Agent", "MusicToolboxUltra-Android");
                if (start > 0) {
                    http.setRequestProperty("Range", "bytes=" + start + "-");
                    http.setRequestProperty("If-Range", entity);
                }
                int status = http.getResponseCode();
                if (status == 404) throw new Missing();
                if (status != 301 && status != 302 && status != 303 && status != 307 && status != 308) {
                    keep = true;
                    return http;
                }
                String location = http.getHeaderField("Location");
                if (location == null) throw new IOException("重定向缺少目标");
                url = new URL(url, location);
            } finally {
                if (!keep) http.disconnect();
            }
        }
        throw new IOException("重定向次数过多");
    }

    String manifest(String channel) throws IOException {
        String release = "beta".equals(channel) ? "download/android-beta/" : "latest/download/";
        HttpURLConnection http = open(new URL(RELEASES + release + "android-update.json"), 0, null);
        try {
            if (http.getResponseCode() != 200 || http.getContentLengthLong() > MAX_MANIFEST) {
                throw new IOException("获取清单失败");
            }
            try (InputStream input = http.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] block = new byte[8192];
                for (int n; (n = input.read(block)) != -1;) {
                    if (out.size() + n > MAX_MANIFEST) throw new IOException("清单过大");
                    out.write(block, 0, n);
                }
                return out.toString("UTF-8");
            }
        } finally {
            http.disconnect();
        }
    }

    private static boolean strong(String value) {
        return value != null && value.length() <= 256 && value.matches("\"[!#-~]+\"");
    }

    // A strong ETag and exact byte boundaries are both required before appending.
    boolean download(URL url, long size, File partial, File validator, Progress progress) throws IOException {
        long start = partial.length();
        if (start == size) return progress.accept(size);
        String entity = validator.isFile() && validator.length() <= 256
                ? new String(Files.readAllBytes(validator.toPath()), StandardCharsets.US_ASCII) : null;
        if (!strong(entity) || start > size) start = 0;
        if (!progress.accept(start)) return false;
        HttpURLConnection http = open(url, start, entity);
        try {
            int status = http.getResponseCode();
            if (start > 0 && (status == 416 || (status == 206 &&
                    (!entity.equals(http.getHeaderField("ETag")) ||
                    !("bytes " + start + "-" + (size - 1) + "/" + size).equals(http.getHeaderField("Content-Range")))))) {
                http.disconnect();
                start = 0;
                http = open(url, 0, null);
                status = http.getResponseCode();
            }
            if (status == 200) start = 0;
            else if (status != 206 || start == 0) throw new IOException("下载未成功");
            long length = http.getContentLengthLong();
            if (length >= 0 && length != size - start) throw new IOException("下载长度不符");
            try (InputStream input = http.getInputStream();
                 FileOutputStream out = new FileOutputStream(partial, start > 0)) {
                if (start == 0) {
                    String tag = http.getHeaderField("ETag");
                    if (strong(tag)) Files.write(validator.toPath(), tag.getBytes(StandardCharsets.US_ASCII));
                    else Files.deleteIfExists(validator.toPath());
                }
                long received = start;
                byte[] block = new byte[CHUNK];
                for (int n; (n = input.read(block)) != -1;) {
                    received += n;
                    if (received > size) throw new IOException("下载超过声明的大小");
                    out.write(block, 0, n);
                    if (!progress.accept(received)) return false;
                }
                if (received != size) throw new IOException("下载不完整");
            }
            return true;
        } finally {
            http.disconnect();
        }
    }

    static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new AssertionError(e);
        }
    }

    static String hex(byte[] bytes) {
        char[] alphabet = "0123456789abcdef".toCharArray();
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) result.append(alphabet[(value & 255) >> 4]).append(alphabet[value & 15]);
        return result.toString();
    }

    static boolean verified(File file, long size, String expected) throws IOException {
        if (!file.isFile() || file.length() != size) return false;
        MessageDigest digest = sha256();
        try (InputStream input = new FileInputStream(file)) {
            byte[] block = new byte[CHUNK];
            for (int n; (n = input.read(block)) != -1;) digest.update(block, 0, n);
        }
        return hex(digest.digest()).equals(expected);
    }
}
