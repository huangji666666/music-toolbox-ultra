package com.huangji.musictoolboxultra;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.function.Consumer;

/** One document or email attachment. Only pull the next chunk after the previous write succeeds. */
final class DiagnosticExport {
    static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final int MAX_CHUNK = 96 * 1024;
    private static final String RECIPIENT = "1751289020@qq.com";
    private final int id, bytes;
    private final Activity host;
    private final Executor io;
    private final Consumer<JSONObject> reply;
    private int offset;
    private boolean writing, closed;
    private OutputStream output; // Used only on the document IO executor.
    private String shareName, mailPackage;
    private File attachment;
    private AlertDialog chooser;

    DiagnosticExport(int id, int bytes, Activity host, Executor io, Consumer<JSONObject> reply) {
        this.id = id;
        this.bytes = bytes;
        this.host = host;
        this.io = io;
        this.reply = reply;
    }

    private void answer(String status) {
        if (closed) return;
        try {
            reply.accept(new JSONObject().put("type", "diagnostic").put("id", id)
                    .put("status", status).put("offset", offset));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        if (!"read".equals(status)) close();
    }

    void cancel() { answer("cancelled"); }
    void fail() { answer("error"); }

    boolean sharing() { return shareName != null; }

    // SENDTO identifies mail apps, but attachments require ACTION_SEND. Never
    // offer a ZIP to general-purpose sharing targets or grant them access.
    void share(String filename) {
        shareName = filename;
        writing = true;
        io.execute(() -> {
            try {
                PackageManager pm = host.getPackageManager();
                Intent mail = new Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:" + RECIPIENT));
                Map<String, String> packages = new LinkedHashMap<>();
                for (ResolveInfo info : pm.queryIntentActivities(mail, PackageManager.MATCH_DEFAULT_ONLY)) {
                    String pkg = info.activityInfo.packageName;
                    Intent send = new Intent(Intent.ACTION_SEND).setType(DiagnosticProvider.MIME).setPackage(pkg);
                    if (info.activityInfo.exported && send.resolveActivity(pm) != null) {
                        packages.put(pkg, info.activityInfo.applicationInfo.loadLabel(pm).toString());
                    }
                }
                host.runOnUiThread(() -> selectMailbox(packages));
            } catch (RuntimeException failed) {
                host.runOnUiThread(this::fail);
            }
        });
    }

    private void selectMailbox(Map<String, String> packages) {
        if (closed) return;
        if (packages.isEmpty()) {
            answer("noMail");
            return;
        }
        String[] ids = packages.keySet().toArray(new String[0]);
        String[] options = new String[ids.length];
        for (int i = 0; i < ids.length; i++) options[i] = packages.get(ids[i]) + "\n" + ids[i];
        chooser = new AlertDialog.Builder(host)
                .setTitle("选择邮箱应用 · " + RECIPIENT)
                .setItems(options, (dialog, index) -> {
                    mailPackage = ids[index];
                    open(null);
                })
                .setNegativeButton(android.R.string.cancel, (dialog, which) -> cancel())
                .setOnCancelListener(dialog -> cancel())
                .show();
    }

    private void complete() {
        if (closed) return;
        if (!sharing()) {
            answer("saved");
            return;
        }
        Uri uri = DiagnosticProvider.uri(host, attachment, shareName);
        Intent mail = new Intent(Intent.ACTION_SEND).setType(DiagnosticProvider.MIME)
                .setPackage(mailPackage)
                .putExtra(Intent.EXTRA_EMAIL, new String[]{RECIPIENT})
                .putExtra(Intent.EXTRA_SUBJECT, "音乐工具箱 Ultra · 调音反馈")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        mail.setClipData(ClipData.newRawUri(shareName, uri));
        try {
            host.startActivity(mail);
        } catch (RuntimeException unavailable) {
            fail();
            return;
        }
        attachment = null; // A mail client may read asynchronously after the activity returns.
        answer("shared");
    }

    void open(Uri uri) {
        if (closed) return;
        writing = true;
        io.execute(() -> {
            try {
                if (sharing()) {
                    attachment = DiagnosticProvider.create(host);
                    output = new FileOutputStream(attachment);
                } else {
                    output = host.getContentResolver().openOutputStream(uri, "wt");
                }
                if (output == null) throw new IOException();
                host.runOnUiThread(() -> {
                    writing = false;
                    answer("read");
                });
            } catch (IOException | RuntimeException failed) {
                host.runOnUiThread(this::fail);
            }
        });
    }

    void accept(JSONObject message) {
        if (closed || message.optInt("id", -1) != id) return;
        String source = message.optString("chunk", "");
        int position = message.optInt("offset", -1);
        int expected = Math.min(MAX_CHUNK, bytes - offset);
        if (writing || position != offset || expected <= 0 || source.length() != (expected + 2) / 3 * 4) {
            fail();
            return;
        }
        writing = true;
        io.execute(() -> {
            try {
                byte[] chunk = Base64.decode(source, Base64.NO_WRAP);
                if (chunk.length != expected || output == null ||
                        (position == 0 && (chunk[0] != 'P' || chunk[1] != 'K' || chunk[2] != 3 || chunk[3] != 4))) {
                    throw new IOException();
                }
                output.write(chunk);
                if (position + chunk.length == bytes) {
                    output.close();
                    output = null;
                }
                host.runOnUiThread(() -> {
                    offset = position + chunk.length;
                    writing = false;
                    if (offset == bytes) complete();
                    else answer("read");
                });
            } catch (IOException | RuntimeException failed) {
                host.runOnUiThread(this::fail);
            }
        });
    }

    void close() {
        if (closed) return;
        closed = true;
        if (chooser != null) chooser.dismiss();
        io.execute(() -> {
            try {
                if (output != null) output.close();
            } catch (IOException ignored) {
                // A cancelled picker or interrupted export has no completion to report.
            }
            output = null;
            if (attachment != null) attachment.delete();
        });
    }
}
