import { useCallback, useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';

const DEVICES_KEY = 'beegreen_devices';

const readDevices = async () => {
  const savedDevices = await SecureStore.getItemAsync(DEVICES_KEY);
  if (!savedDevices) return [];

  const parsedDevices = JSON.parse(savedDevices);
  if (!Array.isArray(parsedDevices)) {
    throw new Error('Saved devices must be a list.');
  }
  return parsedDevices;
};

export const extractDeviceNameFromHtml = html => {
  if (typeof html !== 'string') return null;

  const heading = html.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
  if (!heading) return null;

  const name = heading[1]
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .trim();
  return name || null;
};

export const extractDeviceId = deviceName => {
  if (typeof deviceName !== 'string' || !deviceName.trim()) return null;

  const wifiName = deviceName.trim();
  const prefix = /^BEEGREEN-(.+)$/i.exec(wifiName);
  return prefix ? prefix[1].trim() || null : null;
};

export const formatDeviceId = deviceId =>
  typeof deviceId === 'string' ? deviceId.trim().replace(/^BEEGREEN-/i, '') : '';

export const useDevices = () => {
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);

  const refreshDevices = useCallback(async () => {
    setLoading(true);
    try {
      const savedDevices = await readDevices();
      setDevices(savedDevices);
      return savedDevices;
    } catch (error) {
      console.error('Unable to load saved devices:', error);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshDevices();
  }, [refreshDevices]);

  const updateStoredDevices = useCallback(async update => {
    const currentDevices = await readDevices();
    const updatedDevices = update(currentDevices);
    await SecureStore.setItemAsync(DEVICES_KEY, JSON.stringify(updatedDevices));
    setDevices(updatedDevices);
    return updatedDevices;
  }, []);

  const deviceExists = useCallback(async deviceId => {
    const savedDevices = await readDevices();
    return savedDevices.some(device => device.id === deviceId);
  }, []);

  const addDevice = useCallback(async device => {
    try {
      const id = typeof device?.id === 'string' ? device.id.trim() : '';
      if (!id) throw new Error('A device ID is required.');
      const mqttUsername =
        typeof device.mqttUsername === 'string' ? device.mqttUsername.trim() : '';
      const mqttPassword =
        typeof device.mqttPassword === 'string' ? device.mqttPassword : '';
      if (!mqttUsername || !mqttPassword) {
        throw new Error('Device MQTT credentials are required.');
      }

      let addedDevice;
      await updateStoredDevices(currentDevices => {
        if (currentDevices.some(savedDevice => savedDevice.id === id)) {
          throw new Error('This device is already saved.');
        }

        addedDevice = {
          id,
          name: typeof device.name === 'string' && device.name.trim() ? device.name.trim() : id,
          active: device.active !== false,
          firmwareVersion: device.firmwareVersion || 'unknown',
          mqttUsername,
          mqttPassword,
        };
        return [...currentDevices, addedDevice];
      });
      return { success: true, device: addedDevice };
    } catch (error) {
      console.error('Unable to save device:', error);
      return { success: false, error: error.message };
    }
  }, [updateStoredDevices]);

  const setDeviceActive = useCallback(async (deviceId, active) => {
    try {
      await updateStoredDevices(currentDevices =>
        currentDevices.map(device => (device.id === deviceId ? { ...device, active } : device))
      );
      return true;
    } catch (error) {
      console.error('Unable to update device status:', error);
      return false;
    }
  }, [updateStoredDevices]);

  const deleteDevice = useCallback(async deviceId => {
    try {
      await updateStoredDevices(currentDevices =>
        currentDevices.filter(device => device.id !== deviceId)
      );
      return true;
    } catch (error) {
      console.error('Unable to delete device:', error);
      return false;
    }
  }, [updateStoredDevices]);

  const updateFirmwareVersion = useCallback(async (deviceId, firmwareVersion) => {
    try {
      await updateStoredDevices(currentDevices =>
        currentDevices.map(device =>
          device.id === deviceId ? { ...device, firmwareVersion } : device
        )
      );
    } catch (error) {
      console.error('Unable to update device firmware version:', error);
    }
  }, [updateStoredDevices]);

  const updateDevice = useCallback(async (deviceId, updates) => {
    try {
      let updatedDevice;
      await updateStoredDevices(currentDevices => {
        const updatedDevices = currentDevices.map(device => {
          if (device.id !== deviceId) return device;
          updatedDevice = { ...device, ...updates, id: device.id };
          return updatedDevice;
        });
        if (!updatedDevice) throw new Error('Device not found.');
        return updatedDevices;
      });
      return { success: true, device: updatedDevice };
    } catch (error) {
      console.error('Unable to update device:', error);
      return { success: false, error: error.message };
    }
  }, [updateStoredDevices]);

  return {
    devices,
    loading,
    addDevice,
    setDeviceActive,
    deleteDevice,
    refreshDevices,
    deviceExists,
    updateFirmwareVersion,
    updateDevice,
  };
};
