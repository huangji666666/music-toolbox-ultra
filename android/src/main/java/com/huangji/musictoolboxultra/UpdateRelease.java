package com.huangji.musictoolboxultra;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.net.MalformedURLException;
import java.net.URL;
import java.util.regex.Pattern;

/** Only Android release history belongs here: web build numbers are independent. */
final class UpdateRelease {
    private static final Pattern VERSION = Pattern.compile("[0-9]+\\.[0-9]+\\.[0-9]+(?:[-.][A-Za-z0-9]+)*");
    private static final Pattern HASH = Pattern.compile("[0-9a-f]{64}");
    final String version;
    final int code;
    final int minSdk;
    final String signer;
    final long bytes;
    final String digest;
    final URL url;
    final JSONArray changes = new JSONArray();

    UpdateRelease(String json, String channel, String packageName, long installed)
            throws JSONException, MalformedURLException {
        JSONObject data = new JSONObject(json);
        require(number(data, "schema") == 1 && packageName.equals(data.get("packageName")) &&
                channel.equals(data.get("channel")));
        version = versionOf(data);
        code = number(data, "versionCode");
        minSdk = number(data, "minSdk");
        signer = text(data, "signerSha256", 64);
        JSONObject apk = data.getJSONObject("apk");
        digest = text(apk, "sha256", 64);
        require(HASH.matcher(signer).matches() && HASH.matcher(digest).matches());
        bytes = number(apk, "bytes");
        String link = text(apk, "url", 512);
        String prefix = UpdateTransport.RELEASES + "download/";
        String suffix = "/Music-Toolbox-Ultra-v" + version + ".apk";
        require(link.startsWith(prefix) && link.endsWith(suffix) && link.length() > prefix.length() + suffix.length());
        String tag = link.substring(prefix.length(), link.length() - suffix.length());
        require(tag.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,79}") && !tag.equals("android-beta") && !tag.equals("latest"));
        url = new URL(link);

        JSONArray history = data.getJSONArray("history");
        require(history.length() > 0);
        long previousCode = Long.MAX_VALUE;
        for (int i = 0; i < history.length(); i++) {
            JSONObject item = history.getJSONObject(i);
            int revision = number(item, "versionCode");
            String name = versionOf(item);
            require(revision < previousCode && revision <= 2100000000);
            require(i != 0 || (revision == code && name.equals(version)));
            previousCode = revision;
            String date = text(item, "date", 10);
            require(date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}"));
            JSONArray notes = item.getJSONArray("notes");
            require(notes.length() > 0 && notes.length() <= 150);
            for (int j = 0; j < notes.length(); j++) {
                Object note = notes.get(j);
                require(note instanceof String && !((String) note).trim().isEmpty() && ((String) note).length() <= 2000);
            }
            if (revision > installed) {
                changes.put(new JSONObject().put("version", name).put("versionCode", revision)
                        .put("date", date).put("notes", notes));
            }
        }
    }

    private static void require(boolean ok) throws JSONException {
        if (!ok) throw new JSONException("安卓更新清单无效");
    }

    private static String text(JSONObject data, String key, int max) throws JSONException {
        Object value = data.get(key);
        require(value instanceof String && ((String) value).length() <= max);
        return (String) value;
    }

    private static int number(JSONObject data, String key) throws JSONException {
        Object value = data.get(key);
        require((value instanceof Long || value instanceof Integer)
                && ((Number) value).longValue() > 0 && ((Number) value).longValue() <= Integer.MAX_VALUE);
        return ((Number) value).intValue();
    }

    private static String versionOf(JSONObject data) throws JSONException {
        String value = text(data, "version", 55);
        require(VERSION.matcher(value).matches());
        return value;
    }

    @SuppressWarnings("deprecation")
    static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    @SuppressWarnings("deprecation")
    static int flags() {
        return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    }

    @SuppressWarnings("deprecation")
    boolean sameSigner(PackageInfo info) {
        Signature[] certificates = Build.VERSION.SDK_INT >= 28
                ? (info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners())
                : info.signatures;
        return certificates != null && certificates.length == 1 &&
                signer.equals(UpdateTransport.hex(UpdateTransport.sha256().digest(certificates[0].toByteArray())));
    }

    boolean matches(File file, PackageManager pm, PackageInfo installed) throws IOException {
        if (code <= versionCode(installed) || !sameSigner(installed) ||
                !UpdateTransport.verified(file, bytes, digest)) return false;
        PackageInfo incoming = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags());
        return incoming != null && installed.packageName.equals(incoming.packageName) &&
                version.equals(incoming.versionName) && code == versionCode(incoming) &&
                incoming.applicationInfo != null && incoming.applicationInfo.minSdkVersion == minSdk &&
                minSdk <= Build.VERSION.SDK_INT && sameSigner(incoming);
    }
}
