package com.huangji.musictoolboxultra;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** One temporary, read-only grant per email. Neither the SAF path nor other caches are exposed. */
public final class DiagnosticProvider extends ContentProvider {
    static final String MIME = "application/zip";
    static final String NAME = "MTU-Diagnostic-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}\\.zip";
    private static final Pattern PATH = Pattern.compile("/[0-9a-f]{32}/" + NAME);
    private static final long LIFETIME = TimeUnit.HOURS.toMillis(24);

    private static File directory(Context context) {
        return new File(context.getCacheDir(), "feedback");
    }

    private static boolean expired(File file) {
        return System.currentTimeMillis() - file.lastModified() >= LIFETIME;
    }

    static void prune(Context context) {
        File[] files = directory(context).listFiles();
        if (files != null) for (File file : files) {
            if (expired(file)) file.delete();
        }
    }

    static File create(Context context) throws IOException {
        File dir = directory(context);
        if (!dir.isDirectory() && !dir.mkdir()) throw new IOException();
        prune(context);
        File file = new File(dir, UUID.randomUUID().toString().replace("-", ""));
        if (!file.createNewFile()) throw new IOException();
        return file;
    }

    static Uri uri(Context context, File file, String name) {
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + ".diagnostics")
                .appendPath(file.getName()).appendPath(name).build();
    }

    private File file(Uri uri) {
        String path = uri.getEncodedPath();
        if (path == null || !PATH.matcher(path).matches()) throw new IllegalArgumentException("无效反馈包");
        return new File(directory(getContext()), uri.getPathSegments().get(0));
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return MIME; }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = file(uri);
        if (!"r".equals(mode) || expired(file)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        File file = file(uri);
        String[] columns = projection != null ? projection : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(columns, 1);
        if (file.isFile() && !expired(file)) {
            MatrixCursor.RowBuilder row = cursor.newRow();
            for (String column : columns) {
                if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add(uri.getLastPathSegment());
                else if (OpenableColumns.SIZE.equals(column)) row.add(file.length());
                else row.add(null);
            }
        }
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
