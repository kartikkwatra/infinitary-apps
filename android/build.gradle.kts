plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.jvm) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.roborazzi) apply false
    alias(libs.plugins.play.publisher) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.android.test) apply false
    alias(libs.plugins.baselineprofile) apply false
    alias(libs.plugins.animalsniffer) apply false
}

// Git holds none of the phone's generated files (docs/testing/phone-files.md). Every build asks for them here, so one
// started in a new checkout writes them and one started where a writing was stopped partway never reads half a set. The
// script keeps a whole set as it is, so a set packed on another computer needs none of the generators' packages here.
tasks.register<Exec>("phoneFiles") {
    description = "Writes the phone's generated files unless a whole set is written."
    workingDir = rootDir.resolve("..")
    commandLine("node", "scripts/phone-files.ts", "--if-none")
}
