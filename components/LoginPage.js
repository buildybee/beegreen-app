import React, { useState } from "react";
import { 
  View, 
  StyleSheet, 
  SafeAreaView, 
  Text, 
  TextInput, 
  TouchableOpacity, 
  Alert, 
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform
} from "react-native";
import * as SecureStore from "expo-secure-store";
import { useMqtt } from "../services/mqtt";
import { logApiFailure, logApiRequest, logApiResponse } from "../services/apiLogging";

const API_BASE_URL = "https://185.187.170.228/api";
const MQTT_SERVER = "185.187.170.228";
const MQTT_TLS_PORT = "8883";
const ACCESS_TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;
const DEVICES_STORAGE_KEY = "beegreen_devices";

const loginApiFetch = async (url, options) => {
  logApiRequest("LoginPage", url, options);
  try {
    const response = await fetch(url, options);
    await logApiResponse("LoginPage", url, response);
    return response;
  } catch (error) {
    logApiFailure("LoginPage", url, error);
    throw error;
  }
};

const readResponseData = async response => {
  const responseText = await response.text();
  if (!responseText) return {};

  let responseData;
  try {
    responseData = JSON.parse(responseText);
  } catch (error) {
    if (response.ok) {
      throw new Error("The server returned an invalid response.");
    }
    return {};
  }

  if (!responseData || typeof responseData !== "object" || Array.isArray(responseData)) {
    if (response.ok) {
      throw new Error("The server returned an invalid response.");
    }
    return {};
  }
  return responseData;
};

const LoginPage = ({ onAuthenticated }) => {
  const [LoginUser, setLoginUser] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);
  const mqttServer = MQTT_SERVER;
  const mqttPort = MQTT_TLS_PORT;
  const [LoginPassword, setLoginPassword] = useState('');
  const [isRegistering, setIsRegistering] = useState(false);
  const [showMqttPassword, setShowMqttPassword] = useState(false);
  const { connectWithConfig } = useMqtt();

  const handleLogin = async () => {
    const userEntered = LoginUser;
    const pwdEntered = LoginPassword;
    if (!userEntered || !pwdEntered) {
      Alert.alert("Error", "Enter your username and password.");
      return;
    }

    if (isRegistering && pwdEntered.length < 12) {
      Alert.alert("Error", "Your password must be at least 12 characters.");
      return;
    }

    setIsConnecting(true);
    try {
      const response = await loginApiFetch(
        `${API_BASE_URL}/auth/${isRegistering ? "register" : "login"}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ "username": userEntered, "password": pwdEntered }),
        }
      );
      const expectedStatus = isRegistering ? 201 : 200;
      // responseData has 2 fields ex: {"access_token":"<jwt>","username":"alice_01"}
      const responseData = await readResponseData(response);

      if (!response.ok || response.status !== expectedStatus) {
        throw new Error(
          responseData.detail ||
          responseData.error ||
          responseData.msg ||
          responseData.message ||
          `Request failed with status ${response.status}.`
        );
      }
      if (isRegistering) {
        setIsRegistering(false);
        Alert.alert(
          "Account created",
          "Your account is ready. Sign in with your username and password."
        );
        return;
      }

      if (typeof responseData.access_token !== "string" || !responseData.access_token) {
        throw new Error("The login response did not include an access token.");
      }

      const mqttSetupResponse = await loginApiFetch(
        `${API_BASE_URL}/device-setups`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${responseData.access_token}` },
        }
      );
      const mqttSetupData = await readResponseData(mqttSetupResponse);
      if (!mqttSetupResponse.ok) {
        throw new Error(
          mqttSetupData.detail ||
          mqttSetupData.error ||
          mqttSetupData.message ||
          `Unable to create MQTT setup (status ${mqttSetupResponse.status}).`
        );
      }

      const setupId = mqttSetupData.setup_id;
      const mqttSetupUsername = mqttSetupData.mqtt_username;
      const mqttSetupPassword = mqttSetupData.mqtt_password;
      const setupExpiresIn = Number(mqttSetupData.expires_in);
      if (
        typeof setupId !== "string" ||
        !setupId.trim() ||
        typeof mqttSetupUsername !== "string" ||
        !mqttSetupUsername.trim() ||
        typeof mqttSetupPassword !== "string" ||
        !mqttSetupPassword ||
        !Number.isFinite(setupExpiresIn) ||
        setupExpiresIn <= 0
      ) {
        throw new Error("The server returned incomplete MQTT setup credentials.");
      }

      const existingConfig = await SecureStore.getItemAsync("config");
      const priorConfig = existingConfig ? JSON.parse(existingConfig) : {};
      const config = {
        ...priorConfig,
        username: responseData.username || userEntered,
        accessToken: responseData.access_token,
        tokenExpiresAt: Date.now() + ACCESS_TOKEN_LIFETIME_MS,
        mqttServer,
        mqttPort,
        mqttUser: userEntered,
        mqttPassword: pwdEntered,
        mqttAuthType: 'human',
        mqttSetupUsername,
        mqttSetupPassword,
        mqttSetupId: setupId,
        mqttSetupExpiresAt: Date.now() + setupExpiresIn * 1000,
        mqttSetupStatus: 'pending',
      };

      await SecureStore.setItemAsync("config", JSON.stringify(config));
      void connectWithConfig(config).catch(error => {
        console.warn("MQTT connection unavailable after successful sign-in:", error);
      });

      // Restore the account's device list, including after an app reinstall.
      const devicesResponse = await loginApiFetch(`${API_BASE_URL}/devices`, {
        method: "GET",
        headers: { Authorization: `Bearer ${responseData.access_token}` },
      });
      const devicesData = await readResponseData(devicesResponse);
      if (!devicesResponse.ok || devicesResponse.status !== 200) {
        throw new Error(
          devicesData.detail ||
          devicesData.error ||
          devicesData.msg ||
          devicesData.message ||
          `Unable to load devices (status ${devicesResponse.status}).`
        );
      }
      const deviceIds = devicesData.devices === null ? [] : devicesData.devices;
      if (
        !Array.isArray(deviceIds) ||
        deviceIds.some(deviceId => typeof deviceId !== "string" || !deviceId.trim())
      ) {
        throw new Error("The server returned an invalid device list.");
      }

      const storedDevicesText = await SecureStore.getItemAsync(DEVICES_STORAGE_KEY);
      const storedDevices = storedDevicesText ? JSON.parse(storedDevicesText) : [];
      if (
        !Array.isArray(storedDevices) ||
        storedDevices.some(
          device => !device || typeof device !== "object" || Array.isArray(device) ||
            typeof device.id !== "string"
        )
      ) {
        throw new Error("The saved device list is invalid.");
      }

      const storedDevicesById = new Map(storedDevices.map(device => [device.id, device]));
      const restoredDevices = deviceIds.map(deviceId => {
        const existingDevice = storedDevicesById.get(deviceId);
        return {
          ...existingDevice,
          id: deviceId,
          name: existingDevice?.name || deviceId,
          active: existingDevice?.active !== false,
          firmwareVersion: existingDevice?.firmwareVersion || "unknown",
        };
      });
      await SecureStore.setItemAsync(DEVICES_STORAGE_KEY, JSON.stringify(restoredDevices));

      onAuthenticated(config);
    } catch (error) {
      console.error("Authentication error:", error);
      Alert.alert("Error", error.message || "Unable to authenticate.");
    } finally {
      setIsConnecting(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView 
        style={styles.keyboardAvoidingView}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? 0 : 20}
      >
        <ScrollView 
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          <View style={styles.signupContainer}>
            <Text style={styles.signupText}>BeeGreen</Text>
            <Text style={styles.subtitle}>
              {isRegistering ? "Create your BeeGreen account" : "Sign in to BeeGreen"}
            </Text>
            <Text style={styles.infoText}>
              MQTT setup credentials are created securely after sign-in and expire after 30 minutes.
            </Text>
            
            <TextInput
              style={styles.input}
              placeholder="Username"
              placeholderTextColor="#aaa"
              value={LoginUser}
              onChangeText={setLoginUser}
              autoCapitalize="none"
              autoComplete="username"
              returnKeyType="next"
            />
            
            <View style={styles.passwordContainer}>
              <TextInput
                style={[styles.input, styles.passwordInput]}
                placeholder="Password"
                placeholderTextColor="#aaa"
                value={LoginPassword}
                onChangeText={setLoginPassword}
                secureTextEntry={!LoginPassword}
                autoCapitalize="none"
                autoComplete={isRegistering ? "new-password" : "current-password"}
                returnKeyType="next"
              />
              <TouchableOpacity 
                style={styles.eyeButton}
                onPress={() => setShowMqttPassword(!showMqttPassword)}
              >
                <Text style={styles.eyeButtonText}>
                  {showMqttPassword ? 'HIDE' : 'SHOW'}
                </Text>
              </TouchableOpacity>
            </View>
            
            <TouchableOpacity 
              style={styles.signupButton} 
              onPress={handleLogin}
              activeOpacity={0.8}
              disabled={isConnecting}
            >
              {isConnecting ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={styles.signupButtonText}>
                  {isRegistering ? "Create Account" : "Sign In"}
                </Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.modeButton}
              onPress={() => setIsRegistering(!isRegistering)}
              disabled={isConnecting}
            >
              <Text style={styles.modeButtonText}>
                {isRegistering ? "Already have an account? Sign in" : "New to BeeGreen? Create an account"}
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#2E8B57",
  },
  keyboardAvoidingView: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 20,
  },
  signupContainer: {
    width: '90%',
    maxWidth: 400,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 15,
    padding: 30,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 3.84,
    elevation: 5,
    marginVertical: 20,
  },
  signupText: {
    color: 'white',
    fontWeight: 'bold',
    fontSize: 28,
    marginBottom: 5,
  },
  subtitle: {
    color: 'rgba(255, 255, 255, 0.8)',
    fontSize: 14,
    marginBottom: 25,
  },
  infoText: {
    color: 'rgba(255, 255, 255, 0.8)',
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 18,
    textAlign: 'center',
  },
  input: {
    width: '100%',
    height: 50,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.3)',
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    marginBottom: 15,
    paddingHorizontal: 15,
    borderRadius: 8,
    color: 'white',
    fontSize: 16,
  },
  passwordContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    position: 'relative',
    width: '100%',
    marginBottom: 15,
  },
  passwordInput: {
    flex: 1,
    paddingRight: 70,
  },
  eyeButton: {
    position: 'absolute',
    right: 10,
    padding: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    borderRadius: 4,
  },
  eyeButtonText: {
    color: 'green',
    fontWeight: 'bold',
    fontSize: 12,
  },
  signupButton: {
    backgroundColor: '#1E6F9F',
    width: '100%',
    padding: 15,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  signupButtonText: {
    color: 'white',
    fontWeight: '600',
    fontSize: 16,
    letterSpacing: 0.5,
  },
  modeButton: {
    padding: 12,
    marginTop: 8,
  },
  modeButtonText: {
    color: 'white',
    textAlign: 'center',
    fontSize: 14,
  },
});

export default LoginPage;