import com.android.build.api.variant.ApplicationVariant
import java.util.Properties

// FlowType: version lives in ONE place. versionCode is derived (0.2.1 → 201) so local builds and CI always agree
// and every version bump gives Google Play a higher code. Bump it with the Zed task "Phát hành lên Google Play".
val ftVersionName = "0.2.0"
val ftVersionCode = ftVersionName.split(".").map { it.toInt() }.let { (a, b, c) -> a * 10000 + b * 100 + c }

// FlowType: Play upload key. CI: env FT_KEYSTORE_FILE / FT_KEYSTORE_PASSWORD / FT_KEY_ALIAS / FT_KEY_PASSWORD
// (from GitHub secrets). Local: android/keystore.properties (git-ignored, written by scripts/play-setup.ps1).
val ftSigning: Map<String, String>? = run {
    val env = System.getenv()
    if (!env["FT_KEYSTORE_FILE"].isNullOrBlank()) return@run mapOf(
        "file" to env["FT_KEYSTORE_FILE"]!!, "storePassword" to env["FT_KEYSTORE_PASSWORD"].orEmpty(),
        "alias" to env["FT_KEY_ALIAS"].orEmpty(), "keyPassword" to env["FT_KEY_PASSWORD"].orEmpty(),
    )
    val f = rootProject.file("keystore.properties")
    if (!f.exists()) return@run null
    val p = Properties().apply { f.inputStream().use { load(it) } }
    mapOf("file" to p.getProperty("storeFile"), "storePassword" to p.getProperty("storePassword"),
        "alias" to p.getProperty("keyAlias"), "keyPassword" to p.getProperty("keyPassword"))
}

plugins {
    id("com.android.application")
    kotlin("plugin.serialization") version "2.4.0"
    kotlin("plugin.compose") version "2.4.0"
}

android {
    compileSdk = 37

    defaultConfig {
        applicationId = "app.flowtype.android" // FlowType (keyboard part based on HeliBoard 4.2)
        minSdk = 26
        targetSdk = 37
        versionCode = ftVersionCode
        versionName = ftVersionName
        ndk {
            abiFilters.clear()
            abiFilters.addAll(listOf("armeabi-v7a", "arm64-v8a", "x86", "x86_64"))
        }
        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
    }

    signingConfigs {
        if (ftSigning != null) create("upload") {
            storeFile = file(ftSigning["file"]!!)
            storePassword = ftSigning["storePassword"]
            keyAlias = ftSigning["alias"]
            keyPassword = ftSigning["keyPassword"]
        }
    }

    buildTypes {
        release {
            // FlowType: Play upload key when configured; otherwise the debug key (sideload-only builds)
            signingConfig = signingConfigs.findByName("upload") ?: signingConfigs.getByName("debug")
            isMinifyEnabled = true
            isShrinkResources = false
            isDebuggable = false
            isJniDebuggable = false
        }
        create("nouserlib") { // same as release, but does not allow the user to provide a library
            isMinifyEnabled = true
            isShrinkResources = false
            isDebuggable = false
            isJniDebuggable = false
        }
        debug {
            // "normal" debug has minify for smaller APK to fit the GitHub 25 MB limit when zipped
            // and for better performance in case users want to install a debug APK
            isMinifyEnabled = true
            isJniDebuggable = false
            applicationIdSuffix = ".debug"
        }
        create("runTests") { // build variant for running tests on CI that skips tests known to fail
            isMinifyEnabled = false
            isJniDebuggable = false
        }
        create("debugNoMinify") { // for faster builds in IDE
            isDebuggable = true
            isMinifyEnabled = false
            isJniDebuggable = false
            signingConfig = signingConfigs.getByName("debug")
            applicationIdSuffix = ".debug"
            isDefault = true
        }

        androidComponents.onVariants { variant: ApplicationVariant ->
            if (variant.buildType == "debug") {
                // got a little too big for GitHub after some dependency upgrades, so we remove the largest dictionary
                variant.androidResources.ignoreAssetsPatterns = listOf("main_ro.dict")
                variant.proguardFiles = emptyList()
                //noinspection ProguardAndroidTxtUsage we intentionally use the "normal" file here
                variant.proguardFiles.add(project.layout.buildDirectory.file(project.buildFile.parent + "/dontoptimize.pro"))
                variant.proguardFiles.add(project.layout.buildDirectory.file(project.buildFile.parent + "/proguard-rules.pro"))
            }
            variant.outputs.forEach { output ->
                if (output is com.android.build.api.variant.impl.VariantOutputImpl) {
                    output.outputFileName = "FlowType_${defaultConfig.versionName}-${variant.buildType}.apk"
                }
            }
        }
    }

    buildFeatures {
        viewBinding = true
        buildConfig = true
        compose = true
    }

    externalNativeBuild {
        ndkBuild {
            path = File("src/main/jni/Android.mk")
        }
    }
    ndkVersion = "29.0.14206865"

    packaging {
        jniLibs {
            // shrinks APK by 3 MB, zipped size unchanged
            useLegacyPackaging = true
        }
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // see https://github.com/HeliBorg/HeliBoard/issues/477
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }

    namespace = "helium314.keyboard.latin"
    lint {
        abortOnError = true
    }
}

dependencies {
    // androidx
    implementation("androidx.core:core-ktx:1.17.0") // 1.18.0 requires minSdk 23
    implementation("androidx.recyclerview:recyclerview:1.4.0")
    implementation("androidx.autofill:autofill:1.3.0")
    implementation("androidx.viewpager2:viewpager2:1.1.0")

    // FlowType: Gemini Live WebSocket + REST
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // kotlin
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.11.0")

    // compose
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
    implementation(platform("androidx.compose:compose-bom:2025.11.01")) // newer requires minSdk 23
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")
    "debugNoMinifyImplementation"("androidx.compose.ui:ui-tooling")
    implementation("androidx.navigation:navigation-compose:2.9.8")
    implementation("sh.calvin.reorderable:reorderable:3.1.0") // for easier re-ordering
    implementation("com.github.skydoves:colorpicker-compose:1.1.3") // for user-defined colors, newer requires minSdk 23

    // test
    testImplementation(kotlin("test"))
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlin:kotlin-test-junit")
    testImplementation("org.mockito:mockito-core:5.23.0")
    testImplementation("org.robolectric:robolectric:4.16.1")
    testImplementation("androidx.test:runner:1.7.0")
    testImplementation("androidx.test:core:1.7.0")
}
