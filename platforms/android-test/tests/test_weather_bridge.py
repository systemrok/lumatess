"""Offline source contracts for the standalone Weather dispatch; no APK, network or device."""
from pathlib import Path
import unittest

SRC = Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview'


class WeatherBridge(unittest.TestCase):
    def test_tls_exception_is_private_to_weather_and_has_no_ambient_credentials(self):
        weather = (SRC/'WeatherData.java').read_text('utf-8')
        # Android's HttpsURLConnection consults the app-wide Authenticator on a challenge.
        # There is no per-request override on the supported Android API.
        for source in SRC.rglob('*.java'):
            text = source.read_text('utf-8')
            self.assertNotRegex(text, r'(?:Authenticator|CookieHandler|SSLContext)\s*\.\s*setDefault\s*\(')
            self.assertNotRegex(text, r'\bset(?:DefaultHostnameVerifier|DefaultSSLSocketFactory|HostnameVerifier)\s*\(')
            if source != SRC/'WeatherData.java':
                self.assertNotRegex(text, r'\b(?:setSSLSocketFactory|checkServerTrusted)\s*\(')
        self.assertEqual(weather.count('.setSSLSocketFactory('),1)
        self.assertIn('tls.init(new KeyManager[0]',weather)
        self.assertRegex(weather, r'checkServerTrusted\([^)]*\)\s*\{\s*(?:/\*[^*]*\*/)?\s*\}')

    def test_native_sender(self):
        import os
        import subprocess
        import tempfile
        self.assertTrue((SRC/'WeatherSender.java').is_file(), 'Missing native Weather sender')
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as output:
            sources = ['CachedModes', 'ModeSocket', 'AnalogClockTrace', 'TittlePackets',
                       'ControlTarget', 'TittleStatus', 'NeighborProof', 'WeatherSender']
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8', '-d', output,
                *(SRC/(name+'.java') for name in sources), Path(__file__).with_name('TittleStatusTest.java'),
                Path(__file__).with_name('WeatherSenderTest.java')], check=True)
            subprocess.run(['java', '-ea', '-cp', output, 'local.lumatess.preview.WeatherSenderTest'], check=True)

    def test_start_authorizes_before_lookup_and_device_io(self):
        studio = (SRC/'LocalStudio.java').read_text('utf-8')
        self.assertIn('if(op.equals("studio/weather/start"))', studio)
        start = studio.split('private JSONObject startWeather(', 1)[1].split('\n    }', 1)[0]
        for field in ('"ip"', '"selection"', '"cityId"', '"brightness"', '"unit"'):
            self.assertIn(field, start)
        self.assertLess(start.index('modes.requireSelection('), start.index('weather.current(cityId,receipt.weatherLog)'))
        self.assertLess(start.index('current.check()'), start.index('weather.current(cityId,receipt.weatherLog)'))
        self.assertLess(start.index('weather.current(cityId,receipt.weatherLog)'), start.index('WeatherSender.send('))
        self.assertIn('ControlTarget.verify(', start)
        self.assertIn('epoch!=discoveryEpoch', start)
        self.assertIn('closed', start)
        self.assertIn('cancelled', start)
        self.assertIn('modes.forget(', start)  # mismatched status cannot leave the token valid
        self.assertIn('"weatherAckVerified",true', start)
        self.assertIn('"observation",observation', start)
        self.assertIn('cancelWeather(int id)', studio)
        self.assertIn('WeatherData.Failure', studio)
        self.assertIn('receipt.weatherLog!=null ? "Weather operation not confirmed."',studio)
        self.assertNotIn('WeatherSender', (SRC/'LanServer.java').read_text('utf-8'))

    def test_bridge_typechecks_against_android_sdk(self):
        import os
        import subprocess
        import tempfile
        sdk = Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or
                   Path.home()/'AppData/Local/Android/Sdk') / 'platforms/android-35/android.jar'
        self.assertTrue(sdk.is_file(), 'Android API 35 SDK required for bridge compatibility test')
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as output:
            # No staged assets, dex, resources, APK or app build. Resolve actual sibling types;
            # suppress class generation for all implicit dependencies.
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                '-implicit:none', '-classpath', str(sdk), '-sourcepath', str(SRC.parents[2]), '-d', output,
                str(SRC/'LocalStudio.java'), str(SRC/'WeatherSender.java')], check=True)

    def test_slow_preview_does_not_hold_device_command_gate(self):
        studio = (SRC/'LocalStudio.java').read_text('utf-8')
        request = studio.split('void request(int id,', 1)[1].split('private static void keys', 1)[0]
        self.assertIn('boolean readOnly="studio/weather/cities".equals(op) || "studio/weather/current".equals(op)',request)
        self.assertIn('!readOnly && !busy.compareAndSet(false,true)', request)
        self.assertIn('if(!readOnly){activeWeather=null;busy.set(false);}', request)
        self.assertIn('weatherReads.execute(', request)
        self.assertIn('ArrayBlockingQueue<>', studio)  # never queue unbounded vendor calls or starts
        self.assertIn('weatherReads.shutdownNow()', studio)

    def test_reads_are_independent_of_device_selection(self):
        studio = (SRC/'LocalStudio.java').read_text('utf-8')
        read = studio.split('private JSONObject handle(', 1)[1].split('Inet4Address ip=', 1)[0]
        self.assertIn('"studio/weather/cities"', read)
        self.assertIn('"studio/weather/current"', read)
        self.assertIn('weather.cities(', read)
        self.assertIn('weather.current(weatherInteger(b,"id",1,0xffffffffL),receipt.weatherLog)', read)
        self.assertIn('reply(id,result,receipt.metadata())',studio)
        self.assertIn('JSONObject info=weatherLog!=null?weatherLog:logPlayback()',studio)
        self.assertIn('new WeatherData(host.getAssets()::open)', studio)
        for name in ('studio/weather/cities', 'studio/weather/current'):
            block = read.split('"'+name+'"', 1)[1].split('\n        }', 1)[0]
            for forbidden in ('TittleLink', 'Socket', 'WeatherSender', 'modes.', 'WifiPeer'):
                self.assertNotIn(forbidden, block)


if __name__ == '__main__': unittest.main()
