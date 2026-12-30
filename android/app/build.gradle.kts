plugins { id("com.android.application") }

val keystore: String? = System.getenv("HM_KEYSTORE")

android {
    namespace = "fr.housemodeler.app"
    compileSdk = 36
    defaultConfig {
        applicationId = "fr.housemodeler.app"
        minSdk = 26
        targetSdk = 36
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "0.2.1"
        // Version publiée : le nom vient de l'étiquette, pour que la recherche de mise à jour compare juste.
        System.getenv("GITHUB_REF_NAME")?.takeIf { Regex("v\\d+(\\.\\d+)+").matches(it) }?.let { versionName = it.drop(1) }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("HM_KEYSTORE_PASSWORD")
            keyAlias = "housemodeler"
            keyPassword = System.getenv("HM_KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            // Sans clé de signature personnelle, la version est signée avec la clé de test.
            signingConfig = signingConfigs.getByName(if (keystore != null) "release" else "debug")
            isMinifyEnabled = false
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    // Appareils réels : ARM. Émulateur : x86_64.
    defaultConfig { ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") } }
}

dependencies {
    implementation("com.google.ar:core:1.58.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("androidx.activity:activity-ktx:1.13.1")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test:core-ktx:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
