# Métodos que llama la app web por el puente de JavaScript.
-keepclassmembers class mx.cerca.MainActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
