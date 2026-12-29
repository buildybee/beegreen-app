import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  StyleSheet,
  SafeAreaView,
  Text,
  TextInput,
  TouchableOpacity,
  Alert,
  Modal,
  ScrollView,
  ActivityIndicator,
  Linking,
  KeyboardAvoidingView,
  Platform,
  Switch,
} from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import * as Network from 'expo-network';
import * as SecureStore from 'expo-secure-store';
import Paho from 'paho-mqtt';
import { useAuth } from '../services/auth';
import { useWifiCredentials } from '../services/wifi';
import { useDevices, extractDeviceId, extractDeviceNameFromHtml } from '../services/devices';
import {
  subscribeToDeviceTree,
  parseDeviceIdFromTopic,
  parseDeviceStatus,
  useMqtt,
} from '../services/mqtt';
import { parseStringPayload } from './tools';
import { logApiFailure, logApiRequest, logApiResponse } from '../services/apiLogging';

const DevicePage = ({ navigation }) => {
  const API_BASE_URL = "https://185.187.170.228/api";
  const DEVICES_STORAGE_KEY = "beegreen_devices";
  // Get config from auth context - no need for useEffect to load from SecureStore
  const { config: savedData2, updateConfig } = useAuth();
  const {
    client: mqttClient,
    isConnected: mqttConnected,
    addMessageListener,
    reconnect,
    connectWithConfig,
  } = useMqtt();

  // WiFi credentials service for password auto-fill
  const { savePassword: saveWifiPassword, getPassword: getSavedWifiPassword } =
    useWifiCredentials();

  // Device storage service
  const {
    devices,
    loading: devicesLoading,
    setDeviceActive,
    deleteDevice,
    refreshDevices,
    updateFirmwareVersion,
    updateDevice,
  } = useDevices();

  // MQTT Connection States
  const [device, setDevice] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);

  // WiFi Configuration States
  const [showAddDevice, setShowAddDevice] = useState(true);
  const [showWifiModal, setShowWifiModal] = useState(false);
  const [wifiNetworks, setWifiNetworks] = useState([]);
  const [selectedWifi, setSelectedWifi] = useState(null);
  const [wifiSSID, setWifiSSID] = useState('');
  const [wifiPassword, setWifiPassword] = useState('');
  const [showWifiForm, setShowWifiForm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [pairingStatus, setPairingStatus] = useState('');

  const [showMqttPassword, setShowMqttPassword] = useState(false);
  const [showWifiPassword, setShowWifiPassword] = useState(false);

  // Current device being added (extracted from HTTP response)
  const [currentDeviceId, setCurrentDeviceId] = useState(null);

  // Device name editing state
  const [editingDevice, setEditingDevice] = useState(null);
  const [editedDeviceName, setEditedDeviceName] = useState('');

  const subscribedDevicesRef = useRef(new Set());
  const wasMqttConnectedRef = useRef(false);
  const mqttConnectionRef = useRef({ client: mqttClient, connected: mqttConnected });

  // Calibration state
  const [calibratingDeviceId, setCalibratingDeviceId] = useState(null);

  const [deviceStatus, setDeviceStatus] = useState({});

  useEffect(() => {
    mqttConnectionRef.current = { client: mqttClient, connected: mqttConnected };
  }, [mqttClient, mqttConnected]);

  // Handle MQTT version messages
  const handleMqttMessage = useCallback(
    message => {
      const topic = message.destinationName;
      const deviceId = parseDeviceIdFromTopic(topic);

      if (topic.endsWith('/version') && deviceId) {
        const version = parseStringPayload(message.payloadString);
        if (version) {
          updateFirmwareVersion(deviceId, version);
          console.log(`DevicePage: Updated firmware version for ${deviceId}: ${version}`);
        }
      }

      if (topic.endsWith('/status') && deviceId) {
        setDeviceStatus(previousStatus => ({
          ...previousStatus,
          [deviceId]: parseDeviceStatus(message) ? 'online' : 'offline',
        }));
      }
    },
    [updateFirmwareVersion]
  );

  // Subscribe to version topics for active devices
  const subscribeToActiveDeviceVersions = useCallback(
    client => {
      if (!client || !client.isConnected()) return;

      const activeDevices = devices.filter(d => d.active);

      activeDevices.forEach(device => {
        if (!subscribedDevicesRef.current.has(device.id)) {
          subscribeToDeviceTree(client, device.id);
          subscribedDevicesRef.current.add(device.id);
          setDeviceStatus(previousStatus => ({ ...previousStatus, [device.id]: 'offline' }));
        }
      });
    },
    [devices]
  );

  useEffect(() => addMessageListener(handleMqttMessage), [addMessageListener, handleMqttMessage]);

  useEffect(() => {
    if (wasMqttConnectedRef.current && !mqttConnected) {
      subscribedDevicesRef.current.clear();
      setDeviceStatus(previousStatus =>
        Object.fromEntries(Object.keys(previousStatus).map(deviceId => [deviceId, 'offline']))
      );
    }

    wasMqttConnectedRef.current = mqttConnected;
  }, [mqttConnected]);

  useEffect(() => {
    if (mqttClient && mqttConnected) {
      subscribeToActiveDeviceVersions(mqttClient);
    }
  }, [mqttClient, mqttConnected, subscribeToActiveDeviceVersions]);

  // Enhanced fetch with Android compatibility
  const deviceFetch = async (url, options = {}) => {
    logApiRequest('DevicePage', url, options);
    try {
      // Try regular fetch first
      const response = await fetch(url, {
        ...options,
        timeout: 10000,
        headers: {
          ...options.headers,
          Connection: 'close',
        },
      });
      await logApiResponse('DevicePage', url, response);
      return response;
    } catch (error) {
      console.warn('DevicePage fetch failed; retrying with XMLHttpRequest:', error.message);
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.timeout = 10000;
        xhr.open(options.method || 'GET', url);

        xhr.onload = async () => {
          await logApiResponse(
            'DevicePage',
            url,
            { ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status },
            xhr.responseText
          );
          resolve({
            ok: xhr.status >= 200 && xhr.status < 300,
            status: xhr.status,
            json: () => Promise.resolve(JSON.parse(xhr.responseText)),
            text: () => Promise.resolve(xhr.responseText),
          });
        };

        xhr.onerror = () => {
          const requestError = new Error('Network request failed');
          logApiFailure('DevicePage', url, requestError);
          reject(requestError);
        };
        xhr.ontimeout = () => {
          const requestError = new Error('Request timed out');
          logApiFailure('DevicePage', url, requestError);
          reject(requestError);
        };

        if (options.headers) {
          Object.entries(options.headers).forEach(([key, value]) => {
            xhr.setRequestHeader(key, value);
          });
        }

        xhr.send(options.body);
      });
    }
  };

  const readApiResponse = async response => {
    const responseText = await response.text();
    if (!responseText) return {};

    try {
      const responseData = JSON.parse(responseText);
      if (!responseData || typeof responseData !== 'object' || Array.isArray(responseData)) {
        throw new Error('The server returned an invalid response.');
      }
      return responseData;
    } catch (error) {
      if (response.ok) throw new Error('The server returned an invalid response.');
      return { detail: responseText };
    }
  };

  const getApiErrorMessage = responseData =>
    responseData.detail ||
    responseData.error ||
    responseData.message ||
    responseData.msg ||
    'The server request failed.';

  const isValidTickerId = deviceId =>
    typeof deviceId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(deviceId);

  const ensureSetupCredentials = async () => {
    const hasCredentials =
      typeof savedData2?.mqttSetupId === 'string' &&
      savedData2.mqttSetupId.trim() &&
      typeof savedData2?.mqttSetupUsername === 'string' &&
      savedData2.mqttSetupUsername.trim() &&
      typeof savedData2?.mqttSetupPassword === 'string' &&
      savedData2.mqttSetupPassword;
    const setupExpiresAt = Number(savedData2?.mqttSetupExpiresAt);
    const setupIsPendingAndValid =
      hasCredentials &&
      savedData2.mqttSetupStatus !== 'complete' &&
      Number.isFinite(setupExpiresAt) &&
      setupExpiresAt > Date.now();

    if (setupIsPendingAndValid) return savedData2;

    if (!savedData2?.accessToken) {
      throw new Error('Your sign-in session is missing. Sign in again to create a new device pair.');
    }
    if (typeof savedData2.mqttServer !== 'string' || !savedData2.mqttServer.trim()) {
      throw new Error('The MQTT broker address is missing. Sign in again to restore your setup.');
    }

    const response = await deviceFetch(`${API_BASE_URL}/device-setups`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${savedData2.accessToken}` },
    });
    const responseData = await readApiResponse(response);
    if (!response.ok) {
      throw new Error(getApiErrorMessage(responseData));
    }

    const expiresIn = Number(responseData.expires_in);
    if (
      typeof responseData.setup_id !== 'string' ||
      !responseData.setup_id.trim() ||
      typeof responseData.mqtt_username !== 'string' ||
      !responseData.mqtt_username.trim() ||
      typeof responseData.mqtt_password !== 'string' ||
      !responseData.mqtt_password ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0
    ) {
      throw new Error('The server returned incomplete MQTT setup credentials.');
    }

    const config = await updateConfig({
      mqttSetupUsername: responseData.mqtt_username,
      mqttSetupPassword: responseData.mqtt_password,
      mqttSetupId: responseData.setup_id,
      mqttSetupExpiresAt: Date.now() + expiresIn * 1000,
      mqttSetupStatus: 'pending',
    });
    await connectWithConfig(config);
    return config;
  };

  const getSetupError = responseData => {
    const errorText = [
      responseData.status,
      responseData.code,
      responseData.error,
      responseData.detail,
      responseData.message,
    ]
      .filter(value => typeof value === 'string')
      .join(' ')
      .toLowerCase();

    if (errorText.includes('ownership_conflict')) {
      return 'This ticker belongs to another account.';
    }
    if (errorText.includes('device_id_conflict')) {
      return 'The ticker ID casing does not match the ID already stored by the server.';
    }
    if (errorText.includes('superseded')) {
      return 'This setup pair has been replaced. Create a fresh pair and try again.';
    }
    if (errorText.includes('expired')) {
      return 'This setup pair has expired. Create a fresh pair and try again.';
    }
    return null;
  };

  const waitForSetupCompletion = async (config, deviceId) => {
    const expiresAt = Number(config.mqttSetupExpiresAt);
    const setupUrl = `${API_BASE_URL}/device-setups/${encodeURIComponent(config.mqttSetupId)}`;

    while (Date.now() < expiresAt) {
      const networkState = await Network.getNetworkStateAsync();
      if (networkState.isInternetReachable !== false) {
        try {
          const response = await deviceFetch(setupUrl, {
            method: 'GET',
            headers: { Authorization: `Bearer ${config.accessToken}` },
          });
          const responseData = await readApiResponse(response);
          const setupError = getSetupError(responseData);
          if (setupError) throw new Error(setupError);

          if (!response.ok) {
            if (response.status < 500) {
              throw new Error(getApiErrorMessage(responseData));
            }
          } else if (responseData.status === 'complete' && responseData.acl_ready === true) {
            if (responseData.device_id !== deviceId) {
              if (
                typeof responseData.device_id === 'string' &&
                responseData.device_id.toLowerCase() === deviceId.toLowerCase()
              ) {
                throw new Error(
                  'The ticker ID casing differs from the ID reported by the backend (device_id_conflict).'
                );
              }
              throw new Error('The backend completed setup for a different ticker ID.');
            }
            return responseData;
          }
        } catch (error) {
          if (!/network request failed|request timed out|failed to fetch|network error/i.test(error.message)) {
            throw error;
          }
        }
      }

      setPairingStatus('Waiting for the ticker to connect. Reconnect your phone to the internet if needed.');
      await new Promise(resolve => setTimeout(resolve, 3000));
    }

    throw new Error('The pending setup expired. Reconnect to the internet and create a fresh MQTT pair.');
  };

  const refreshAccountDevices = async (config, pairedDeviceId) => {
    const response = await deviceFetch(`${API_BASE_URL}/devices`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.accessToken}` },
    });
    const responseData = await readApiResponse(response);
    if (!response.ok) throw new Error(getApiErrorMessage(responseData));

    const serverDeviceIds = responseData.devices === null ? [] : responseData.devices;
    if (
      !Array.isArray(serverDeviceIds) ||
      serverDeviceIds.some(deviceId => typeof deviceId !== 'string' || !deviceId.trim())
    ) {
      throw new Error('The server returned an invalid device list.');
    }
    if (!serverDeviceIds.includes(pairedDeviceId)) {
      throw new Error('Setup completed, but the ticker is not yet present in your device list.');
    }

    const savedDevicesText = await SecureStore.getItemAsync(DEVICES_STORAGE_KEY);
    const savedDevices = savedDevicesText ? JSON.parse(savedDevicesText) : [];
    if (
      !Array.isArray(savedDevices) ||
      savedDevices.some(
        savedDevice =>
          !savedDevice ||
          typeof savedDevice !== 'object' ||
          Array.isArray(savedDevice) ||
          typeof savedDevice.id !== 'string'
      )
    ) {
      throw new Error('The saved device list is invalid.');
    }

    const casingConflict = savedDevices.find(
      savedDevice =>
        savedDevice.id !== pairedDeviceId &&
        savedDevice.id.toLowerCase() === pairedDeviceId.toLowerCase()
    );
    if (casingConflict) {
      throw new Error('The ticker ID casing differs from the ID already saved on this phone (device_id_conflict).');
    }

    const savedDevicesById = new Map(savedDevices.map(savedDevice => [savedDevice.id, savedDevice]));
    const refreshedDevices = [...new Set(serverDeviceIds)].map(deviceId => {
      const existingDevice = savedDevicesById.get(deviceId);
      return {
        ...existingDevice,
        id: deviceId,
        name: existingDevice?.name || deviceId,
        active: existingDevice?.active !== false,
        firmwareVersion: existingDevice?.firmwareVersion || 'unknown',
        ...(deviceId === pairedDeviceId
          ? {
              mqttUsername: config.mqttSetupUsername,
              mqttPassword: config.mqttSetupPassword,
            }
          : {}),
      };
    });

    await SecureStore.setItemAsync(DEVICES_STORAGE_KEY, JSON.stringify(refreshedDevices));
    await refreshDevices();
  };

  const waitForFreshTickerMessage = (deviceId, timeoutMs = 120000) =>
    new Promise((resolve, reject) => {
      let settled = false;
      let subscribedClient = null;
      let reconnecting = false;
      let interval;
      const deadline = Date.now() + timeoutMs;

      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearInterval(interval);
        unsubscribe();
        callback(value);
      };

      const unsubscribe = addMessageListener(message => {
        const topic = message.destinationName;
        if (
          parseDeviceIdFromTopic(topic) === deviceId &&
          (topic === `${deviceId}/version` || topic === `${deviceId}/status`) &&
          message.retained === false
        ) {
          finish(resolve);
        }
      });

      const checkConnectionAndSubscribe = async () => {
        if (settled) return;
        if (Date.now() >= deadline) {
          finish(reject, new Error('No fresh MQTT message was received from the ticker within two minutes.'));
          return;
        }

        const { client, connected } = mqttConnectionRef.current;
        if (!client || !connected || !client.isConnected()) {
          subscribedClient = null;
          subscribedDevicesRef.current.delete(deviceId);
          if (!reconnecting) {
            reconnecting = true;
            try {
              await reconnect();
            } catch (error) {
              console.warn('DevicePage: MQTT reconnect attempt failed:', error.message);
            } finally {
              reconnecting = false;
            }
          }
          return;
        }

        if (client !== subscribedClient || !subscribedDevicesRef.current.has(deviceId)) {
          try {
            subscribeToDeviceTree(client, deviceId);
            subscribedClient = client;
            subscribedDevicesRef.current.add(deviceId);
          } catch (error) {
            finish(reject, error);
          }
        }
      };

      interval = setInterval(checkConnectionAndSubscribe, 1000);
      checkConnectionAndSubscribe();
    });

  /**
   * Fetch device info and extract device ID from HTML response
   * @returns {Promise<string|null>} - Device ID or null if not found
   */
  const fetchDeviceId = async () => {
    try {
      const response = await deviceFetch('http://192.168.4.1/');
      const html = await response.text();

      // Extract device name from <h3> tag
      const deviceName = extractDeviceNameFromHtml(html);
      if (!deviceName) {
        console.log('DevicePage: Could not extract device name from HTML');
        return null;
      }

      // Extract device ID from name
      const deviceId = extractDeviceId(deviceName);
      console.log('DevicePage: Extracted device ID:', deviceId);

      return deviceId;
    } catch (error) {
      console.error('DevicePage: Error fetching device ID:', error);
      return null;
    }
  };

  const checkDeviceConnection = async () => {
    try {
      // Check if connected to WiFi
      const { isConnected } = await Network.getNetworkStateAsync();
      if (!isConnected) {
        Alert.alert('Verify if your Mobile Data is disbaled');
        Alert.alert('Not Connected', "Please connect to your BeeGreen's WiFi network first", [
          { text: 'Open WiFi Settings', onPress: () => Linking.openSettings() },
          { text: 'OK' },
        ]);
        return false;
      }

      // Verify we're on the right network (192.168.4.x)
      const ip = await Network.getIpAddressAsync();
      if (!ip.startsWith('192.168.4.')) {
        Alert.alert('Wrong Network', `Connect to BeeGreen's WiFi network (current IP: ${ip})`, [
          { text: 'Open WiFi Settings', onPress: () => Linking.openSettings() },
          { text: 'OK' },
        ]);
        return false;
      }

      // Test if device is responding
      try {
        const ping = await deviceFetch('http://192.168.4.1', { method: 'HEAD' });
        if (!ping.ok) throw new Error('Device not responding');
        return true;
      } catch (pingError) {
        throw new Error("Device not reachable. Please ensure it's powered on");
      }
    } catch (error) {
      Alert.alert('Connection Error', error.message);
      return false;
    }
  };

  const scanWifiNetworks = async () => {
    try {
      setIsScanning(true);
      if (!(await checkDeviceConnection())) return;

      // Extract device ID before proceeding
      const deviceId = await fetchDeviceId();
      if (!isValidTickerId(deviceId)) {
        throw new Error('Could not read a valid ticker ID. It must contain 1–128 ASCII letters, digits, "_" or "-".');
      }
      const casingConflict = devices.find(
        savedDevice =>
          savedDevice.id !== deviceId &&
          savedDevice.id.toLowerCase() === deviceId.toLowerCase()
      );
      if (casingConflict) {
        throw new Error('The ticker ID casing differs from the ID already saved on this phone (device_id_conflict).');
      }
      setCurrentDeviceId(deviceId);

      // First try the standard endpoint
      let response = await deviceFetch('http://192.168.4.1/wifiscan');
      let data = await response.text(); // Get raw response first
      // Try to parse as JSON, fallback to plain text
      try {
        data = JSON.parse(data);
        setDevice(JSON.stringify(data, null, 2));
      } catch (e) {
        console.log('Response not JSON, trying alternative endpoints');

        // Try common alternative endpoints
        const endpoints = [
          'http://192.168.4.1/scan',
          'http://192.168.4.1/wifiscan',
          'http://192.168.4.1/wifi-scan',
        ];

        for (const endpoint of endpoints) {
          try {
            response = await deviceFetch(endpoint);
            data = await response.json();
            break; // Exit loop if successful
          } catch (err) {
            console.log(`Failed on ${endpoint}`, err);
          }
        }
      }

      // Handle different response formats
      if (typeof data === 'string') {
        // If response is plain text, try to extract networks
        const networks = data
          .split('\n')
          .filter(line => line.includes('SSID:'))
          .map(line => {
            const ssid = line.replace('SSID:', '').trim();
            return { ssid, rssi: -50 }; // Default signal strength
          });

        if (networks.length > 0) {
          setWifiNetworks(networks);
          setShowWifiModal(true);
          return;
        }
        throw new Error('No networks found in text response');
      } else if (Array.isArray(data)) {
        // Handle array response format
        setWifiNetworks(data);
        setShowWifiModal(true);
      } else if (data.networks) {
        // Handle object with networks property
        setWifiNetworks(data.networks);
        setShowWifiModal(true);
      } else {
        throw new Error('Unexpected response format');
      }
      // console.log('device selected', data);
    } catch (error) {
      console.error('WiFi Scan Error:', error);
      Alert.alert(
        'Scan Failed',
        error.message.includes('No networks')
          ? 'No WiFi networks found. Please ensure:\n\n1. Your device has WiFi capability\n2. There are networks in range\n3. The device firmware supports scanning'
          : error.message
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleWifiSelect = async wifi => {
    setSelectedWifi(wifi);
    setWifiSSID(wifi.ssid);

    // Always hide password when form opens (security best practice)
    setShowWifiPassword(false);

    // Check for saved credentials and pre-populate password
    const savedPassword = await getSavedWifiPassword(wifi.ssid);
    if (savedPassword) {
      setWifiPassword(savedPassword);
    } else {
      setWifiPassword(''); // Clear any previous password
    }

    setShowWifiForm(true);
  };

  // Rescan WiFi networks without closing modal
  const rescanWifiNetworks = async () => {
    try {
      setIsScanning(true);

      if (!(await checkDeviceConnection())) return;

      let response = await deviceFetch('http://192.168.4.1/wifiscan');
      let data = await response.text();

      try {
        data = JSON.parse(data);
        setDevice(JSON.stringify(data, null, 2));
      } catch (e) {
        const endpoints = [
          'http://192.168.4.1/scan',
          'http://192.168.4.1/wifiscan',
          'http://192.168.4.1/wifi-scan',
        ];

        for (const endpoint of endpoints) {
          try {
            response = await deviceFetch(endpoint);
            data = await response.json();
            break;
          } catch (err) {
            console.log(`Failed on ${endpoint}`, err);
          }
        }
      }

      if (typeof data === 'string') {
        const networks = data
          .split('\n')
          .filter(line => line.includes('SSID:'))
          .map(line => {
            const ssid = line.replace('SSID:', '').trim();
            return { ssid, rssi: -50 };
          });

        if (networks.length > 0) {
          setWifiNetworks(networks);
          return;
        }
        throw new Error('No networks found');
      } else if (Array.isArray(data)) {
        setWifiNetworks(data);
      } else if (data.networks) {
        setWifiNetworks(data.networks);
      } else {
        throw new Error('Unexpected response format');
      }
    } catch (error) {
      console.error('WiFi Rescan Error:', error);
      Alert.alert('Rescan Failed', error.message);
    } finally {
      setIsScanning(false);
    }
  };

  const saveWifiCredentials = async () => {
    try {
      setIsSaving(true);
      setPairingStatus('Sending Wi-Fi and MQTT setup credentials to the ticker...');

      const config = await ensureSetupCredentials();

      if (!(await checkDeviceConnection())) return;

      if (!isValidTickerId(currentDeviceId)) {
        throw new Error('A valid ticker ID is required before pairing.');
      }

      const formData = new URLSearchParams();
      formData.append('s', wifiSSID);
      formData.append('p', wifiPassword);
      formData.append('mqtt_server', config.mqttServer);
      formData.append('mqtt_port', '8883');
      formData.append('username', config.mqttSetupUsername);
      formData.append('password', config.mqttSetupPassword);

      const response = await deviceFetch('http://192.168.4.1/wifisave', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formData.toString(),
      });

      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

      setPairingStatus('Waiting for the backend to confirm the ticker and prepare its access...');
      await waitForSetupCompletion(config, currentDeviceId);
      await updateConfig({ mqttSetupStatus: 'complete' });

      setPairingStatus('Refreshing your device list...');
      await refreshAccountDevices(config, currentDeviceId);

      setPairingStatus('Waiting for a fresh MQTT message from the ticker...');
      await waitForFreshTickerMessage(currentDeviceId);

      await updateConfig({
        deviceAdded: true,
        wifiSSID,
        wifiPassword,
        mqttSetupStatus: 'complete',
      });

      // Save WiFi credentials for future auto-fill (secure storage)
      await saveWifiPassword(wifiSSID, wifiPassword);

      Alert.alert(
        'Success',
        `Ticker ${currentDeviceId} is paired and has sent a fresh MQTT message. The MQTT pair remains securely stored for reconnects.`
      );
      setShowWifiForm(false);
      setShowWifiModal(false);
      setShowAddDevice(true);
      setCurrentDeviceId(null);
      setPairingStatus('');

    } catch (error) {
      console.error('Error saving WiFi credentials:', error);
      setPairingStatus('');
      Alert.alert('Pairing failed', error.message);
    } finally {
      setIsSaving(false);
    }
  };

  /**
   * Handle device active toggle
   */
  const handleToggleDevice = async (deviceId, currentActive) => {
    const newActive = !currentActive;
    const success = await setDeviceActive(deviceId, newActive);

    if (!success) {
      Alert.alert('Error', 'Failed to update device status');
    }
  };

  /**
   * Handle device deletion
   */
  const handleDeleteDevice = (deviceId, deviceName) => {
    Alert.alert(
      'Delete Device',
      `Are you sure you want to delete "${deviceName}"? This action cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const success = await deleteDevice(deviceId);
            if (!success) {
              Alert.alert('Error', 'Failed to delete device');
            }
          },
        },
      ]
    );
  };

  /**
   * Start editing a device name
   */
  const handleEditDeviceName = deviceItem => {
    setEditingDevice(deviceItem);
    setEditedDeviceName(deviceItem.name);
  };

  /**
   * Save the edited device name
   */
  const handleSaveDeviceName = async () => {
    if (!editingDevice || !editedDeviceName.trim()) {
      Alert.alert('Error', 'Device name cannot be empty');
      return;
    }

    const result = await updateDevice(editingDevice.id, { name: editedDeviceName.trim() });

    if (result.success) {
      setEditingDevice(null);
      setEditedDeviceName('');
    } else {
      Alert.alert('Error', result.error || 'Failed to update device name');
    }
  };

  /**
   * Cancel editing device name
   */
  const handleCancelEditDeviceName = () => {
    setEditingDevice(null);
    setEditedDeviceName('');
  };

  const handleRefreshDevices = useCallback(() => {
    refreshDevices();
    if (!mqttConnected) {
      reconnect();
    }
  }, [mqttConnected, reconnect, refreshDevices]);

  const isDeviceOnline = deviceId => mqttConnected && deviceStatus[deviceId] === 'online';

  const handleCalibrationPress = deviceId => {
    if (!isDeviceOnline(deviceId)) {
      Alert.alert('Device Offline', 'Calibration is available only while the device is online.');
      return;
    }

    Alert.alert(
      'Calibrate Motor',
      'This will run the motor for 10 seconds. Ensure water is available and the gardening setup is fully complete before proceeding.',
      [
        {
          text: 'Cancel',
          style: 'cancel',
        },
        {
          text: 'Proceed',
          onPress: () => handleCalibrateDevice(deviceId),
        },
      ],
      { cancelable: true }
    );
  };

  /**
   * Handle calibration request
   */
  const handleCalibrateDevice = deviceId => {
    if (!mqttClient || !mqttClient.isConnected()) {
      Alert.alert('Error', 'MQTT connection not available. Please try again.');
      return;
    }

    if (!isDeviceOnline(deviceId)) {
      Alert.alert('Device Offline', 'Calibration is available only while the device is online.');
      return;
    }

    setCalibratingDeviceId(deviceId);
    const topic = `${deviceId}/calibrate`;
    const payload = '1'; // Send 1 to trigger calibration

    try {
      const message = new Paho.Message(payload);
      message.destinationName = topic;
      message.qos = 1;
      message.retained = false;

      mqttClient.send(message);
      console.log(`DevicePage: Sent calibration command to ${topic}`);

      // Show success message
      Alert.alert('Calibration Started', `10-second pump calibration started for ${deviceId}`);

      // Clear calibrating state after 12 seconds (10s calibration + 2s buffer)
      setTimeout(() => {
        setCalibratingDeviceId(null);
        Alert.alert(
          'Calibration Complete',
          'Device calibration finished. Current threshold has been auto-set.'
        );
      }, 12000);
    } catch (error) {
      console.error('DevicePage: Error sending calibration command:', error);
      Alert.alert('Error', 'Failed to send calibration command');
      setCalibratingDeviceId(null);
    }
  };

  /**
   * Render a single device item in the list
   */
  const renderDeviceItem = deviceItem => {
    const deviceOnline = isDeviceOnline(deviceItem.id);

    return (
      <View key={deviceItem.id} style={styles.deviceItem}>
        <View style={styles.deviceInfo}>
          <View style={styles.deviceNameRow}>
            <MaterialIcons
              name='device-hub'
              size={20}
              color={deviceItem.active ? '#4CAF50' : '#9CA3AF'}
            />
            <Text style={[styles.deviceName, !deviceItem.active && styles.deviceNameInactive]}>
              {deviceItem.name}
            </Text>
            <TouchableOpacity
              style={styles.editNameButton}
              onPress={() => handleEditDeviceName(deviceItem)}
            >
              <MaterialIcons name='edit' size={16} color='#5E72E4' />
            </TouchableOpacity>
          </View>
          <Text style={styles.deviceVersion}>
            Firmware: {deviceItem.firmwareVersion || 'unknown'}
          </Text>
        </View>

        <View style={styles.deviceActions}>
          <TouchableOpacity
            style={[
              styles.calibrateButton,
              (!deviceItem.active || !deviceOnline) && styles.calibrateButtonDisabled,
              calibratingDeviceId === deviceItem.id && styles.calibrateButtonCalibrating,
            ]}
            onPress={() => handleCalibrationPress(deviceItem.id)}
            disabled={!deviceItem.active || !deviceOnline || calibratingDeviceId === deviceItem.id}
          >
            {calibratingDeviceId === deviceItem.id ? (
              <ActivityIndicator color='white' size='small' />
            ) : (
              <MaterialIcons
                name='settings'
                size={22}
                color={deviceItem.active && deviceOnline ? '#FFC107' : '#BDBDBD'}
              />
            )}
          </TouchableOpacity>
          <Switch
            value={deviceItem.active}
            onValueChange={() => handleToggleDevice(deviceItem.id, deviceItem.active)}
            trackColor={{ false: '#E5E7EB', true: '#86EFAC' }}
            thumbColor={deviceItem.active ? '#4CAF50' : '#9CA3AF'}
          />
          <TouchableOpacity
            style={styles.deleteButton}
            onPress={() => handleDeleteDevice(deviceItem.id, deviceItem.name)}
          >
            <MaterialIcons name='delete-outline' size={22} color='#F44336' />
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        style={styles.keyboardAvoidingView}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}
      >
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps='handled'
          keyboardDismissMode='interactive'
        >
          {/* Device List Section */}
          <View style={styles.deviceListContainer}>
            <View style={styles.deviceListHeader}>
              <View style={styles.deviceListTitleRow}>
                <Text style={styles.deviceListTitle}>My Devices</Text>
              </View>
              <TouchableOpacity
                accessibilityHint={
                  mqttConnected
                    ? 'Refreshes the device list'
                    : 'Refreshes the device list and reconnects MQTT'
                }
                accessibilityLabel={
                  mqttConnected ? 'Refresh devices' : 'Refresh devices and reconnect MQTT'
                }
                accessibilityRole='button'
                onPress={handleRefreshDevices}
                disabled={devicesLoading}
              >
                {devicesLoading ? (
                  <ActivityIndicator size='small' color='#4CAF50' />
                ) : (
                  <MaterialIcons name='refresh' size={24} color='#4CAF50' />
                )}
              </TouchableOpacity>
              {showAddDevice && (
                <TouchableOpacity
                  style={[styles.signupButton, styles.addDeviceButton]}
                  onPress={scanWifiNetworks}
                  activeOpacity={0.8}
                  disabled={isScanning}
                >
                  {isScanning ? (
                    <ActivityIndicator color='white' />
                  ) : (
                    <Text style={styles.signupButtonText}>ADD DEVICE</Text>
                  )}
                </TouchableOpacity>
              )}
            </View>

            {devicesLoading ? (
              <View style={styles.loadingContainer}>
                <ActivityIndicator size='small' color='#4CAF50' />
                <Text style={styles.loadingText}>Loading devices...</Text>
              </View>
            ) : devices.length > 0 ? (
              <View style={styles.deviceList}>{devices.map(renderDeviceItem)}</View>
            ) : (
              <View style={styles.emptyContainer}>
                <MaterialIcons name='devices' size={48} color='rgba(255,255,255,0.3)' />
                <Text style={styles.emptyText}>No devices added yet</Text>
                <Text style={styles.emptySubtext}>
                  Tap ADD DEVICE to configure your first BeeGreen device
                </Text>
              </View>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* WiFi Networks Modal */}
      <Modal
        visible={showWifiModal}
        animationType='slide'
        transparent={true}
        onRequestClose={() => setShowWifiModal(false)}
      >
        <View style={styles.modalContainer}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Available WiFi Networks</Text>
              <TouchableOpacity
                style={styles.rescanButton}
                onPress={rescanWifiNetworks}
                disabled={isScanning}
              >
                {isScanning ? (
                  <ActivityIndicator size='small' color='#4CAF50' />
                ) : (
                  <MaterialIcons name='refresh' size={24} color='#4CAF50' />
                )}
              </TouchableOpacity>
            </View>
            <ScrollView style={styles.wifiList}>
              {wifiNetworks.length > 0 ? (
                wifiNetworks.map((wifi, index) => (
                  <TouchableOpacity
                    key={index}
                    style={styles.wifiItem}
                    onPress={() => handleWifiSelect(wifi)}
                  >
                    <Text style={styles.wifiText}>
                      {wifi.ssid} (Signal: {wifi.rssi} dBm)
                    </Text>
                    <MaterialIcons
                      name='wifi'
                      size={20}
                      color={wifi.rssi > -50 ? '#4CAF50' : wifi.rssi > -70 ? '#FFC107' : '#F44336'}
                    />
                  </TouchableOpacity>
                ))
              ) : (
                <Text style={styles.noNetworksText}>No networks found</Text>
              )}
            </ScrollView>
            <TouchableOpacity style={styles.closeButton} onPress={() => setShowWifiModal(false)}>
              <Text style={styles.closeButtonText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* WiFi Credentials Form Modal */}
      <Modal
        visible={showWifiForm}
        animationType='slide'
        transparent={true}
        onRequestClose={() => setShowWifiForm(false)}
      >
        <View style={styles.modalContainer}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Enter WiFi Credentials</Text>
            <Text style={styles.selectedWifiText}>
              Network: {selectedWifi?.ssid} (Signal: {selectedWifi?.rssi} dBm)
            </Text>

            <TextInput
              style={styles.input}
              placeholder='WiFi SSID'
              placeholderTextColor='#aaa'
              value={wifiSSID}
              onChangeText={setWifiSSID}
              editable={false}
            />

            <View style={styles.passwordContainer}>
              <TextInput
                style={[styles.input, styles.passwordInput]}
                placeholder='WiFi Password'
                placeholderTextColor='#aaa'
                value={wifiPassword}
                onChangeText={setWifiPassword}
                secureTextEntry={!showWifiPassword}
                autoCapitalize='none'
                color='#333'
                returnKeyType='done'
              />
              <TouchableOpacity
                style={styles.eyeButton}
                onPress={() => setShowWifiPassword(!showWifiPassword)}
              >
                <Text style={styles.eyeButtonText}>{showWifiPassword ? 'HIDE' : 'SHOW'}</Text>
              </TouchableOpacity>
            </View>

            {isSaving && pairingStatus ? (
              <Text style={{ color: '#555', marginTop: 12, textAlign: 'center' }}>
                {pairingStatus}
              </Text>
            ) : null}

            <TouchableOpacity
              style={[styles.signupButton, { marginTop: 20 }]}
              onPress={saveWifiCredentials}
              activeOpacity={0.8}
              disabled={isSaving || !wifiPassword}
            >
              {isSaving ? (
                <ActivityIndicator color='white' />
              ) : (
                <Text style={styles.signupButtonText}>Save WiFi Credentials</Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.closeButton, { marginTop: 10 }]}
              onPress={() => setShowWifiForm(false)}
            >
              <Text style={styles.closeButtonText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Edit Device Name Modal */}
      <Modal
        visible={editingDevice !== null}
        animationType='fade'
        transparent={true}
        onRequestClose={handleCancelEditDeviceName}
      >
        <View style={styles.modalContainer}>
          <View style={styles.editNameModalContent}>
            <Text style={styles.modalTitle}>Edit Device Name</Text>

            <TextInput
              style={styles.editNameInput}
              placeholder='Enter device name'
              placeholderTextColor='#aaa'
              value={editedDeviceName}
              onChangeText={setEditedDeviceName}
              autoFocus={true}
              maxLength={50}
            />

            <View style={styles.editNameButtonRow}>
              <TouchableOpacity
                style={styles.editNameCancelButton}
                onPress={handleCancelEditDeviceName}
              >
                <Text style={styles.editNameCancelButtonText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.editNameSaveButton,
                  !editedDeviceName.trim() && styles.editNameSaveButtonDisabled,
                ]}
                onPress={handleSaveDeviceName}
                disabled={!editedDeviceName.trim()}
              >
                <Text style={styles.editNameSaveButtonText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  addDeviceButton: {
    backgroundColor: '#4CAF50',
    marginBottom: 10,
  },
  calibrateButton: {
    alignItems: 'center',
    backgroundColor: 'transparent',
    borderColor: '#FFC107',
    borderRadius: 20,
    borderWidth: 1.5,
    height: 36,
    justifyContent: 'center',
    marginRight: 8,
    width: 36,
  },
  calibrateButtonCalibrating: {
    borderColor: '#FFC107',
    opacity: 1,
  },
  calibrateButtonDisabled: {
    borderColor: '#BDBDBD',
    opacity: 0.5,
  },
  closeButton: {
    alignItems: 'center',
    backgroundColor: '#f44336',
    borderRadius: 5,
    padding: 10,
  },
  closeButtonText: {
    color: 'white',
    fontWeight: '600',
  },
  container: {
    backgroundColor: '#2E8B57',
    flex: 1,
  },
  deleteButton: {
    marginLeft: 10,
    padding: 4,
  },
  deviceActions: {
    alignItems: 'center',
    flexDirection: 'row',
  },
  deviceInfo: {
    flex: 1,
  },
  deviceItem: {
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.95)',
    borderRadius: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 10,
    padding: 15,
  },
  deviceList: {
    marginTop: 10,
  },
  deviceListContainer: {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 15,
    marginHorizontal: 20,
    marginTop: 20,
    maxWidth: 400,
    padding: 20,
    width: '90%',
  },
  deviceListHeader: {
    flexDirection: 'column',
    marginBottom: 10,
  },
  deviceListTitle: {
    color: 'white',
    fontSize: 18,
    fontWeight: 'bold',
  },
  deviceListTitleRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  deviceName: {
    color: '#333',
    fontSize: 16,
    fontWeight: '600',
    marginLeft: 8,
  },
  deviceNameInactive: {
    color: '#9CA3AF',
  },
  deviceNameRow: {
    alignItems: 'center',
    flexDirection: 'row',
  },
  deviceVersion: {
    color: '#666',
    fontSize: 12,
    marginLeft: 28,
    marginTop: 4,
  },
  editNameButton: {
    marginLeft: 8,
    padding: 4,
  },
  editNameButtonRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  editNameCancelButton: {
    alignItems: 'center',
    backgroundColor: '#F7FAFC',
    borderColor: '#E2E8F0',
    borderRadius: 8,
    borderWidth: 1,
    flex: 1,
    marginRight: 8,
    padding: 12,
  },
  editNameCancelButtonText: {
    color: '#4A5568',
    fontSize: 14,
    fontWeight: '600',
  },
  editNameInput: {
    backgroundColor: '#F7FAFC',
    borderColor: '#E2E8F0',
    borderRadius: 8,
    borderWidth: 1,
    color: '#333',
    fontSize: 16,
    marginBottom: 20,
    marginTop: 16,
    padding: 12,
  },
  editNameModalContent: {
    backgroundColor: 'white',
    borderRadius: 12,
    maxWidth: 320,
    padding: 24,
    width: '80%',
  },
  editNameSaveButton: {
    alignItems: 'center',
    backgroundColor: '#4CAF50',
    borderRadius: 8,
    flex: 1,
    marginLeft: 8,
    padding: 12,
  },
  editNameSaveButtonDisabled: {
    backgroundColor: '#CBD5E0',
  },
  editNameSaveButtonText: {
    color: 'white',
    fontSize: 14,
    fontWeight: '600',
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: 30,
  },
  emptySubtext: {
    color: 'rgba(255, 255, 255, 0.5)',
    fontSize: 12,
    marginTop: 5,
    textAlign: 'center',
  },
  emptyText: {
    color: 'rgba(255, 255, 255, 0.7)',
    fontSize: 14,
    marginTop: 10,
  },
  eyeButton: {
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    borderRadius: 4,
    padding: 8,
    position: 'absolute',
    right: 10,
  },
  eyeButtonText: {
    color: 'green',
    fontSize: 12,
    fontWeight: 'bold',
  },
  input: {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderColor: 'rgba(255, 255, 255, 0.3)',
    borderRadius: 8,
    borderWidth: 1,
    color: 'white',
    fontSize: 16,
    height: 50,
    marginBottom: 15,
    paddingHorizontal: 15,
    width: '100%',
  },
  keyboardAvoidingView: {
    flex: 1,
  },
  loadingContainer: {
    alignItems: 'center',
    paddingVertical: 20,
  },
  loadingText: {
    color: 'rgba(255, 255, 255, 0.7)',
    fontSize: 14,
    marginTop: 10,
  },
  modalContainer: {
    alignItems: 'center',
    backgroundColor: 'rgba(0, 45, 0, 0.5)',
    flex: 1,
    justifyContent: 'center',
  },
  modalContent: {
    backgroundColor: 'white',
    borderRadius: 10,
    maxHeight: '80%',
    padding: 20,
    width: '80%',
  },
  modalHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 15,
  },
  modalTitle: {
    color: '#333',
    flex: 1,
    fontSize: 18,
    fontWeight: 'bold',
    textAlign: 'center',
  },
  noNetworksText: {
    color: '#777',
    padding: 10,
    textAlign: 'center',
  },
  passwordContainer: {
    alignItems: 'center',
    flexDirection: 'row',
    marginBottom: 15,
    position: 'relative',
    width: '100%',
  },
  passwordInput: {
    flex: 1,
    paddingRight: 70,
  },
  rescanButton: {
    alignItems: 'center',
    borderColor: '#4CAF50',
    borderRadius: 20,
    borderWidth: 1,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  scrollContent: {
    alignItems: 'center',
    flexGrow: 1,
    paddingVertical: 20,
  },
  scrollView: {
    flex: 1,
  },
  selectedWifiText: {
    color: '#555',
    marginBottom: 15,
    textAlign: 'center',
  },
  signupButton: {
    alignItems: 'center',
    backgroundColor: '#1E6F9F',
    borderRadius: 8,
    justifyContent: 'center',
    marginTop: 10,
    padding: 15,
    width: '100%',
  },
  signupButtonText: {
    color: 'white',
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: 0.5,
  },
  subtitle: {
    color: 'rgba(255, 255, 255, 0.8)',
    fontSize: 14,
    marginBottom: 25,
  },
  wifiItem: {
    alignItems: 'center',
    borderBottomColor: '#eee',
    borderBottomWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: 10,
  },
  wifiList: {
    marginBottom: 15,
    maxHeight: 300,
  },
  wifiText: {
    color: '#333',
    fontSize: 16,
  },
});

export default DevicePage;
