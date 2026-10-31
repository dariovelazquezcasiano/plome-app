package com.local.appplomeria;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;

@CapacitorPlugin(name = "IncomingBackup")
public class IncomingBackupPlugin extends Plugin {
    private static final int MAX_BACKUP_BYTES = 100 * 1024 * 1024;

    @PluginMethod
    public void readIncomingFile(PluginCall call) {
        Intent intent = getActivity().getIntent();
        Uri uri = intent.getData();
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || uri == null) {
            call.reject("No se recibio un archivo de respaldo");
            return;
        }

        String fileName = getFileName(uri);
        String lowerName = fileName.toLowerCase();
        String mimeType = getContext().getContentResolver().getType(uri);
        boolean isPortableBackup = lowerName.endsWith(".tgz") || lowerName.endsWith(".tar.gz")
            || "application/gzip".equalsIgnoreCase(mimeType)
            || "application/x-gzip".equalsIgnoreCase(mimeType)
            || "application/x-compressed-tar".equalsIgnoreCase(mimeType);
        if (!isPortableBackup) {
            call.reject("El archivo recibido no parece ser un respaldo de Plome-APP");
            return;
        }

        try (InputStream input = getContext().getContentResolver().openInputStream(uri);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            if (input == null) throw new IllegalStateException("No se pudo leer el archivo recibido");

            byte[] buffer = new byte[32 * 1024];
            int total = 0;
            int count;
            while ((count = input.read(buffer)) != -1) {
                total += count;
                if (total > MAX_BACKUP_BYTES) {
                    call.reject("El respaldo supera el limite de 100 MB");
                    return;
                }
                output.write(buffer, 0, count);
            }

            JSObject result = new JSObject();
            result.put("name", fileName);
            result.put("data", Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("No se pudo leer el respaldo recibido", error);
        }
    }

    private String getFileName(Uri uri) {
        try (Cursor cursor = getContext().getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (nameIndex >= 0) return cursor.getString(nameIndex);
            }
        } catch (Exception ignored) {
            // Fall back to the last URI segment when the provider has no display name.
        }

        String segment = uri.getLastPathSegment();
        return segment == null ? "respaldo.tar.gz" : segment;
    }
}
