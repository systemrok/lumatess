# Stay on your home network

## 1. Your home Wi-Fi

**Desktop:** Choose **Settings → Set up a new Tittle → Smart setup**.

**Android only:** In standalone mode, choose **Settings → Set up a new Tittle → Smart setup**.

**Desktop:** Use **2.4 GHz Wi-Fi** if possible. Choose **Open Wi-Fi settings** if prompted.

**Windows only:** For Wi-Fi access, choose **Open Location settings** and allow desktop apps. **Private Ethernet** also works on the same network.

**macOS only:** Allow **Local Network** access. For Wi-Fi, choose **Open Location Services** if prompted. Ethernet also works on the same network.

**Android:** Join your **2.4 GHz Wi-Fi** and choose **Check Wi-Fi**. If asked, allow Wi-Fi access.

Check the Wi-Fi name and enter the password.

> **Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area.**

## 2. Select an access point

In **Advanced Wi-Fi settings**, choose **Refresh access points** or enter the BSSID manually. Your router lists the **2.4 GHz BSSID** (access point address).

On **5 or 6 GHz**, Lumatess automatically picks the strongest 2.4 GHz match. Both bands need the same Wi-Fi name and password. Your router must allow multicast between bands.

**Windows only:** No Wi-Fi adapter? Enter the BSSID. Lumatess cannot verify it over Ethernet.

**Windows only:** Already on 2.4 GHz? In Command Prompt, run `netsh wlan show interfaces` and look for **AP BSSID**.

**macOS only:** Already on 2.4 GHz? In Terminal, run `sudo wdutil info` and look for **BSSID**. Use your Mac login password, not your Wi-Fi password.

Choose **Continue**. No match? Use **AP setup**.

## 3. Prepare your Tittle

With Tittle on, hold Power for **5 seconds**. Release at the **white waterfall**. Check the network name and choose **Connect** once.

## 4. Connecting

Keep Lumatess open for up to one minute. Check **Settings → Discover** before retrying.

## 5. Setup complete

Look for **Setup complete** and a green glow. Choose **Done**.
