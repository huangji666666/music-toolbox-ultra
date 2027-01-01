package com.huangji.musictoolboxultra;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

/** The only resource origin in the WebView. No file URLs, network fallback or page cache. */
final class LocalSite {
    private static final String HOST = "appassets.androidplatform.net";
    static final String HOME = "https://" + HOST + "/";
    private static final Pattern ASSET = Pattern.compile("/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+(?:[.][A-Za-z0-9_-]+)*");
    private static final String POLICY =
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
            "img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:; " +
            "object-src 'none'; frame-src 'none'; frame-ancestors 'none'; worker-src 'none'; " +
            "base-uri 'none'; form-action 'none'";

    static boolean trusted(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getEncodedAuthority());
    }

    static boolean home(Uri uri) {
        return trusted(uri) && ("/".equals(uri.getEncodedPath()) || "/index.html".equals(uri.getEncodedPath()));
    }

    static WebResourceResponse open(AssetManager assets, WebResourceRequest request, float topCssPx) {
        Uri uri = request.getUrl();
        if (!"GET".equals(request.getMethod()) || !trusted(uri) ||
                (request.isForMainFrame() && !home(uri))) return missing();
        String path = uri.getEncodedPath();
        if ("/".equals(path)) path = "/index.html";
        if (path == null || !ASSET.matcher(path).matches()) return missing();
        String mime = mimeType(path);
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        if (mime.equals("text/html")) headers.put("Content-Security-Policy", POLICY);
        String charset = (mime.startsWith("audio/") || mime.startsWith("image/")) ? null : "UTF-8";
        try {
            InputStream stream = assets.open("www" + path, AssetManager.ACCESS_STREAMING);
            if ("/app-entry.css".equals(path) && topCssPx > 0) {
                // First paint only. DeviceBridge's inline CSS value wins after page load.
                String inset = ":root{--safe-t:" + topCssPx + "px}\n";
                stream = new SequenceInputStream(
                        new ByteArrayInputStream(inset.getBytes(StandardCharsets.UTF_8)), stream);
            }
            return new WebResourceResponse(mime, charset, 200, "OK", headers, stream);
        } catch (IOException missing) {
            return missing();
        }
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
    }

    private static String mimeType(String path) {
        switch (path.substring(path.lastIndexOf('.') + 1)) {
            case "html": return "text/html";
            case "js": return "application/javascript";
            case "css": return "text/css";
            case "webmanifest": return "application/manifest+json";
            case "json": return "application/json";
            case "png": return "image/png";
            case "jpg": return "image/jpeg";
            case "svg": return "image/svg+xml";
            case "wav": return "audio/wav";
            case "mp3": return "audio/mpeg";
            default: return "text/plain";
        }
    }
}
