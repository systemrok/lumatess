"""Offline WeatherData JVM fixture only. No APK, Gradle, DEX, emulator, or network."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parents[1]


class WeatherDataTest(unittest.TestCase):
    def test_offline_service(self):
        sdk = Path(os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT') or Path.home() / 'AppData/Local/Android/Sdk')
        android = sdk / 'platforms/android-35/android.jar'
        layout = Path(os.getenv('WEATHER_LAYOUTLIB') or Path.home() / 'AppData/Local/Programs/Android Studio/plugins/design-tools/lib/layoutlib.jar')
        self.assertTrue(android.is_file(), 'Set ANDROID_HOME to an installed SDK with platform 35')
        self.assertTrue(layout.is_file(), 'Set WEATHER_LAYOUTLIB to the installed Android Studio layoutlib.jar (runnable Android JSON classes)')
        service = HERE / 'src/local/lumatess/preview/WeatherData.java'
        self.assertTrue(service.is_file(), 'Missing native WeatherData service')
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as classes:
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8', '-cp', str(android), '-d', classes,
                            str(service), str(HERE / 'tests/weather/WeatherDataFixture.java')], check=True)
            subprocess.run(['java', '-Xmx64m', '-cp', os.pathsep.join((classes, str(layout))), 'local.lumatess.preview.WeatherDataFixture',
                            str(HERE.parents[1] / 'app/resources/weather/cities.idx')], check=True)


if __name__ == '__main__':
    unittest.main()
