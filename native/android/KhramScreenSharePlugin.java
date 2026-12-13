package com.khram.messenger;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "KhramScreenShare")
public class KhramScreenSharePlugin extends Plugin {
    private static final int REQUEST_CODE = 7214;
    private BroadcastReceiver frameReceiver;

    @Override
    public void load() {
        frameReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (intent == null || !ScreenCaptureService.ACTION_FRAME.equals(intent.getAction())) return;
                String frame = intent.getStringExtra("jpeg");
                if (frame == null) return;
                JSObject payload = new JSObject();
                payload.put("jpeg", frame);
                notifyListeners("frame", payload);
            }
        };
        IntentFilter filter = new IntentFilter(ScreenCaptureService.ACTION_FRAME);
        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(frameReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(frameReceiver, filter);
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Окно приложения недоступно");
            return;
        }
        MediaProjectionManager manager = (MediaProjectionManager) activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (manager == null) {
            call.reject("На этом устройстве недоступна системная демонстрация экрана");
            return;
        }
        startActivityForResult(call, manager.createScreenCaptureIntent(), "screenPermissionResult");
    }

    @ActivityCallback
    private void screenPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Демонстрация экрана отменена");
            return;
        }
        Intent service = new Intent(getContext(), ScreenCaptureService.class);
        service.putExtra("resultCode", result.getResultCode());
        service.putExtra("resultData", result.getData());
        try {
            if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(service);
            else getContext().startService(service);
            call.resolve();
        } catch (Exception error) {
            call.reject("Не удалось запустить системную трансляцию: " + error.getMessage(), error);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), ScreenCaptureService.class));
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        try {
            if (frameReceiver != null) getContext().unregisterReceiver(frameReceiver);
        } catch (Exception ignored) {}
        getContext().stopService(new Intent(getContext(), ScreenCaptureService.class));
        super.handleOnDestroy();
    }
}
