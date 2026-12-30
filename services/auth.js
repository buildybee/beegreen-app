import { useCallback, useEffect, useState } from 'react';
import * as SecureStore from 'expo-secure-store';

export const useAuth = () => {
  const [config, setConfig] = useState(null);

  useEffect(() => {
    let active = true;

    const loadConfig = async () => {
      try {
        const savedConfig = await SecureStore.getItemAsync('config');
        if (!savedConfig) {
          if (active) setConfig(null);
          return;
        }

        const parsedConfig = JSON.parse(savedConfig);
        if (!parsedConfig || typeof parsedConfig !== 'object' || Array.isArray(parsedConfig)) {
          throw new Error('Saved configuration must be an object.');
        }
        if (active) setConfig(parsedConfig);
      } catch (error) {
        console.error('Unable to load saved configuration:', error);
      }
    };

    loadConfig();
    return () => {
      active = false;
    };
  }, []);

  const updateConfig = useCallback(async updates => {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      throw new Error('Configuration updates must be an object.');
    }

    const savedConfig = await SecureStore.getItemAsync('config');
    const currentConfig = savedConfig ? JSON.parse(savedConfig) : {};
    const updatedConfig = { ...currentConfig, ...updates };
    await SecureStore.setItemAsync('config', JSON.stringify(updatedConfig));
    setConfig(updatedConfig);
    return updatedConfig;
  }, []);

  const logout = useCallback(async () => {
    await SecureStore.deleteItemAsync('config');
    setConfig(null);
    return true;
  }, []);

  return { config, updateConfig, logout };
};
