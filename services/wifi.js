import * as SecureStore from 'expo-secure-store';
import { PermissionsAndroid, Platform } from 'react-native';
import WifiManager from 'react-native-wifi-reborn';

const WIFI_PASSWORDS_KEY = 'beegreen_wifi_passwords';

export const scanBeeGreenWifiNetworks = async () => {
  if (Platform.OS !== 'android') {
    throw new Error('Scanning nearby Wi-Fi networks is only supported on Android.');
  }

  if (typeof WifiManager?.reScanAndLoadWifiList !== 'function') {
    throw new Error(
      'Wi-Fi scanning is not available in this app build. Rebuild and reinstall the Android app with react-native-wifi-reborn; Expo Go does not include this native module.'
    );
  }

  if (Platform.Version >= 23) {
    const permission = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );
    if (permission !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error('Location permission is required to scan nearby Wi-Fi networks.');
    }
  }

  const networks = await WifiManager.reScanAndLoadWifiList();
  return networks.filter(
    network => typeof network.SSID === 'string' && /^BEEGREEN-/i.test(network.SSID)
  );
};

const readWifiPasswords = async () => {
  const savedPasswords = await SecureStore.getItemAsync(WIFI_PASSWORDS_KEY);
  if (!savedPasswords) return {};

  const passwords = JSON.parse(savedPasswords);
  if (!passwords || typeof passwords !== 'object' || Array.isArray(passwords)) {
    throw new Error('Saved Wi-Fi credentials have an invalid format.');
  }
  return passwords;
};

export const useWifiCredentials = () => ({
  savePassword: async (ssid, password) => {
    if (typeof ssid !== 'string' || !ssid.trim() || typeof password !== 'string') {
      throw new Error('A Wi-Fi network and password are required.');
    }

    const passwords = await readWifiPasswords();
    passwords[ssid] = password;
    await SecureStore.setItemAsync(WIFI_PASSWORDS_KEY, JSON.stringify(passwords));
  },
  getPassword: async ssid => {
    if (typeof ssid !== 'string' || !ssid.trim()) {
      throw new Error('A Wi-Fi network name is required.');
    }

    const passwords = await readWifiPasswords();
    return typeof passwords[ssid] === 'string' ? passwords[ssid] : null;
  },
});
