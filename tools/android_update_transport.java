package com.huangji.musictoolboxultra;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

/** Deterministic HTTP byte-stream fixtures; real downloader and range validator, no network. */
final class UpdateTransportQa {
    private static final URL ORIGIN;
    static {
        try {
            ORIGIN = URI.create(UpdateTransport.RELEASES + "download/v1/pack.apk").toURL();
        } catch (Exception error) {
            throw new AssertionError(error);
        }
    }

    private static final class Response extends HttpURLConnection {
        final Map<String, String> headers = new HashMap<>();
        final byte[] bytes;

        Response(int status, byte[] data) {
            super(ORIGIN);
            responseCode = status;
            bytes = data;
            headers.put("ETag", "\"one\"");
        }

        Response with(String key, String value) { headers.put(key, value); return this; }
        @Override public int getResponseCode() { return responseCode; }
        @Override public InputStream getInputStream() { return new ByteArrayInputStream(bytes); }
        @Override public String getHeaderField(String key) { return headers.get(key); }
        @Override public long getContentLengthLong() { return bytes.length; }
        @Override public void disconnect() {}
        @Override public boolean usingProxy() { return false; }
        @Override public void connect() {}
    }

    private static void require(boolean ok, String reason) {
        if (!ok) throw new AssertionError(reason);
    }

    public static void main(String[] args) throws IOException {
        Path work = Path.of(args[0]);
        File file = work.resolve("test.partial.apk").toFile();
        File tag = work.resolve("test.etag").toFile();
        byte[] bytes = new byte[125000];
        for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) (i % 239);
        String digest = UpdateTransport.hex(UpdateTransport.sha256().digest(bytes));
        ArrayDeque<Response> queue = new ArrayDeque<>();
        UpdateTransport transport = new UpdateTransport(url -> queue.remove());
        queue.add(new Response(302, null).with("Location", "https://release-assets.githubusercontent.com/ok"));
        queue.add(new Response(200, bytes));
        require(!transport.download(ORIGIN, bytes.length, file, tag, n -> n < 60000), "pause");
        int offset = (int) file.length();
        require(offset >= 60000 && offset < bytes.length, "partial");
        byte[] tail = Arrays.copyOfRange(bytes, offset, bytes.length);
        Response resumed = new Response(206, tail).with("Content-Range", "bytes " + offset + "-124999/125000");
        queue.add(resumed);
        require(transport.download(ORIGIN, bytes.length, file, tag, n -> true), "resume");
        require(("bytes=" + offset + "-").equals(resumed.getRequestProperty("Range")), "range");
        require("\"one\"".equals(resumed.getRequestProperty("If-Range")), "validator");
        require(UpdateTransport.verified(file, bytes.length, digest), "whole bytes");
        bytes[0]++;
        Files.write(file.toPath(), bytes);
        require(!UpdateTransport.verified(file, bytes.length, digest), "reject corruption");
        for (int status : new int[]{200, 206, 416}) {
            Files.write(file.toPath(), new byte[offset]);
            if (status != 200) {
                queue.add(new Response(status, tail).with("Content-Range", "bytes 3-124999/125000"));
            }
            queue.add(new Response(200, bytes));
            require(transport.download(ORIGIN, bytes.length, file, tag, n -> true), "restart");
            require(Arrays.equals(bytes, Files.readAllBytes(file.toPath())), "fresh file");
        }
        queue.add(new Response(302, null).with("Location", "https://github.com.evil.invalid/app.apk"));
        try {
            transport.manifest("stable");
            throw new AssertionError("host");
        } catch (IOException ok) { require(ok.getMessage().contains("来源"), "host rejected"); }
        queue.add(new Response(200, new byte[UpdateTransport.MAX_MANIFEST + 1]));
        try {
            transport.manifest("stable");
            throw new AssertionError("manifest size");
        } catch (IOException ok) { require(queue.isEmpty(), "manifest rejected"); }
        queue.add(new Response(404, null));
        try {
            transport.manifest("beta");
            throw new AssertionError("404");
        } catch (UpdateTransport.Missing ok) { require(queue.isEmpty(), "404 reported"); }
        queue.add(new Response(200, new byte[]{123, 125}));
        require("{}".equals(transport.manifest("stable")), "JSON body");
        System.out.println("GitHub manifest, redirect, pause, resume, restart, corruption and 404 checks passed.");
    }
}
