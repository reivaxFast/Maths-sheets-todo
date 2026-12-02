package com.xavierhoward.todo;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The colour behind the status and navigation bars. Where Android's WebView is older than version
 * 140 the page stops short of the bars and the window's background shows there, so it has to match
 * the page's theme. Capacitor's SystemBars paints it from the activity's windowBackground each time
 * its style is set (and again when the phone is rotated), so changing that is all it takes:
 * script.js calls this just before SystemBars.setStyle.
 */
@CapacitorPlugin(name = "Backdrop")
public class BackdropPlugin extends Plugin {

    @PluginMethod
    public void setTheme(PluginCall call) {
        String theme = call.getString("theme", "");
        int style = "light".equals(theme) ? R.style.BackdropLight
            : "dark".equals(theme) ? R.style.BackdropDark
            : R.style.BackdropClassic;
        getBridge().executeOnMainThread(() -> {
            getActivity().getTheme().applyStyle(style, true);
            call.resolve();
        });
    }
}
