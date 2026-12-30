import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { NativeModules } from 'react-native';
import { Buffer } from 'buffer';
import mqtt from 'mqtt';
import Paho from 'paho-mqtt';

if (!globalThis.Buffer) globalThis.Buffer = Buffer;

const DEFAULT_MQTT_PORT = 8883;
const MQTT_RECONNECT_PERIOD_MS = 2000;

const MqttContext = createContext(null);

export const buildTopic = (deviceId, topic) => `${deviceId}/${topic}`;

export const parseDeviceIdFromTopic = topic => {
  if (typeof topic !== 'string') return null;
  const separator = topic.indexOf('/');
  return separator > 0 ? topic.slice(0, separator) : null;
};

export const parseStringPayload = payload => {
  if (payload === null || payload === undefined) return '';
  if (typeof payload !== 'string') return String(payload);

  const trimmedPayload = payload.trim();
  if (!trimmedPayload) return '';

  try {
    const parsedPayload = JSON.parse(trimmedPayload);
    if (typeof parsedPayload === 'string' || typeof parsedPayload === 'number') {
      return String(parsedPayload).trim();
    }
    if (parsedPayload && typeof parsedPayload === 'object') {
      const value =
        parsedPayload.version ??
        parsedPayload.firmwareVersion ??
        parsedPayload.payload ??
        parsedPayload.value ??
        parsedPayload.message ??
        parsedPayload.status;
      return value === undefined || value === null
        ? JSON.stringify(parsedPayload)
        : String(value).trim();
    }
    return String(parsedPayload);
  } catch {
    return trimmedPayload;
  }
};

export const parseDeviceStatus = message => {
  const rawPayload = message?.payloadString;
  if (rawPayload === undefined || rawPayload === null) return false;

  let value = rawPayload;
  try {
    const parsedPayload = JSON.parse(rawPayload);
    if (typeof parsedPayload === 'boolean' || typeof parsedPayload === 'number') {
      value = parsedPayload;
    } else if (parsedPayload && typeof parsedPayload === 'object') {
      value =
        parsedPayload.online ??
        parsedPayload.status ??
        parsedPayload.payload ??
        parsedPayload.value;
    }
  } catch {
    // Non-JSON status payloads are interpreted as plain text below.
  }

  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'online', 'connected', 'on'].includes(
    String(value ?? '').trim().toLowerCase()
  );
};

const validateSubscription = (client, deviceId) => {
  if (!client || !client.isConnected()) {
    throw new Error('Cannot subscribe while the MQTT client is disconnected.');
  }
  if (typeof deviceId !== 'string' || !deviceId.trim()) {
    throw new Error('A device ID is required to subscribe.');
  }
};

export const subscribeToDeviceTree = (client, deviceId) => {
  validateSubscription(client, deviceId);
  client.subscribe(`${deviceId}/#`);
};

export const MqttProvider = ({ children }) => {
  const [client, setClient] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState('idle');
  const [connectionError, setConnectionError] = useState(null);
  const clientRef = useRef(null);
  const listenersRef = useRef(new Set());
  const connectingRef = useRef(false);
  const connectionPromiseRef = useRef(null);
  const connectedConfigRef = useRef(null);
  const mountedRef = useRef(true);

  const connect = useCallback(async suppliedConfig => {
    if (connectionPromiseRef.current) {
      if (!suppliedConfig) return connectionPromiseRef.current;
      throw new Error('An MQTT connection attempt is already in progress.');
    }

    const sameCredentials = (first, second) =>
      first &&
      second &&
      first.mqttServer === second.mqttServer &&
      first.mqttPort === second.mqttPort &&
      first.mqttUser === second.mqttUser &&
      first.mqttPassword === second.mqttPassword &&
      first.mqttAuthType === second.mqttAuthType;

    if (
      clientRef.current?.isConnected() &&
      (!suppliedConfig || sameCredentials(connectedConfigRef.current, suppliedConfig))
    ) {
      if (mountedRef.current) {
        setIsConnected(true);
        setConnectionStatus('connected');
      }
      return true;
    }

    if (clientRef.current) {
      const previousClient = clientRef.current;
      clientRef.current = null;
      connectedConfigRef.current = null;
      if (mountedRef.current) {
        setClient(null);
        setIsConnected(false);
      }
      previousClient.disconnect();
    }

    connectingRef.current = true;
    const attempt = (async () => {
      try {
        let config = suppliedConfig;
        if (!config) {
          const savedConfig = await SecureStore.getItemAsync('config');
          if (!savedConfig) {
            if (mountedRef.current) setConnectionStatus('idle');
            return false;
          }
          config = JSON.parse(savedConfig);
        }

        const host = config.mqttServer;
        const port = Number(config.mqttPort || DEFAULT_MQTT_PORT);
        if (
          typeof host !== 'string' ||
          !host.trim() ||
          typeof config.mqttUser !== 'string' ||
          !config.mqttUser.trim() ||
          typeof config.mqttPassword !== 'string' ||
          !config.mqttPassword ||
          !Number.isInteger(port) ||
          port <= 0 ||
          port > 65535
        ) {
          throw new Error('MQTT server configuration is incomplete. Sign in again to reconnect.');
        }
        if (config.mqttAuthType !== 'human') {
          throw new Error('Your saved MQTT credentials are outdated. Sign in again to reconnect.');
        }
        if (!mountedRef.current) return false;

        setConnectionStatus('connecting');
        setConnectionError(null);

        const clientId = `beegreen-${Crypto.randomUUID()}`;
        const mqttOptions = {
          clientId,
          username: config.mqttUser,
          password: config.mqttPassword,
          clean: true,
          connectTimeout: 10000,
          keepalive: 30,
          protocolVersion: 4,
          reconnectPeriod: 0,
          timerVariant: 'native',
          manualConnect: true,
        };
        let transportClient;
        if (typeof NativeModules.TcpSockets?.startTLS === 'function') {
          const TcpSocketModule = require('react-native-tcp-socket');
          const TcpSocket = TcpSocketModule.default || TcpSocketModule;
          transportClient = new mqtt.Client(
            () => TcpSocket.connectTLS({ host, port, rejectUnauthorized: true }),
            mqttOptions
          );
        } else {
          const webSocketUrl = `wss://${host}:8884/mqtt`;
          console.log(`Using MQTT over WebSockets at ${webSocketUrl}.`);
          transportClient = mqtt.connect(webSocketUrl, {
            ...mqttOptions,
            forceNativeWebSocket: true,
          });
        }
        const mqttClient = {
          isConnected: () => transportClient.connected,
          subscribe: (topic, qos = 0) => transportClient.subscribe(topic, { qos }),
          send: message =>
            transportClient.publish(message.destinationName, message.payloadString, {
              qos: message.qos || 0,
              retain: message.retained || false,
            }),
          disconnect: () => transportClient.end(true),
        };
        clientRef.current = mqttClient;
        if (mountedRef.current) setClient(mqttClient);

        await new Promise((resolve, reject) => {
          let settled = false;
          let wasConnected = false;
          const timeout = setTimeout(
            () => fail(new Error('MQTT connection timed out.')),
            15000
          );
          const fail = error => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            if (clientRef.current === mqttClient) {
              clientRef.current = null;
              if (mountedRef.current) {
                setClient(null);
                setIsConnected(false);
              }
            }
            transportClient.end(true);
            reject(error);
          };

          transportClient.on('connect', () => {
            if (clientRef.current !== mqttClient) {
              fail(new Error('MQTT client changed before the connection completed.'));
              return;
            }

            wasConnected = true;
            transportClient.options.reconnectPeriod = MQTT_RECONNECT_PERIOD_MS;
            connectedConfigRef.current = config;
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              resolve(true);
            }
            if (mountedRef.current) {
              setIsConnected(true);
              setConnectionStatus('connected');
              setConnectionError(null);
            }
            console.log(`Connected to MQTT host ${host}:${port} with client ${clientId}`);
          });

          transportClient.on('message', (topic, payload, packet) => {
            const message = {
              destinationName: topic,
              payloadString: payload.toString(),
              retained: packet.retain,
            };
            listenersRef.current.forEach(listener => {
              try {
                listener(message);
              } catch (error) {
                console.error('MQTT message listener failed:', error);
              }
            });
          });

          transportClient.on('reconnect', () => {
            if (clientRef.current !== mqttClient || !mountedRef.current) return;
            setIsConnected(false);
            setConnectionStatus('connecting');
          });

          transportClient.on('close', () => {
            if (clientRef.current !== mqttClient || !mountedRef.current) return;
            setIsConnected(false);
            if (wasConnected) {
              setConnectionStatus('error');
              setConnectionError('MQTT connection was lost.');
            }
          });

          transportClient.on('error', error => {
            if (clientRef.current !== mqttClient) return;
            if (!settled) {
              fail(error);
            } else if (mountedRef.current) {
              setConnectionError(error.message || 'MQTT connection failed.');
              console.error(`MQTT connection to ${host}:${port} failed:`, error);
            }
          });

          transportClient.connect();
        });

        return true;
      } catch (error) {
        connectingRef.current = false;
        if (mountedRef.current) {
          setIsConnected(false);
          setConnectionStatus('error');
          setConnectionError(error.message || 'MQTT connection failed.');
        }
        throw error;
      } finally {
        connectingRef.current = false;
      }
    })();

    connectionPromiseRef.current = attempt;
    try {
      return await attempt;
    } finally {
      if (connectionPromiseRef.current === attempt) connectionPromiseRef.current = null;
    }
  }, []);

  const connectWithConfig = useCallback(config => connect(config), [connect]);

  const addMessageListener = useCallback(listener => {
    if (typeof listener !== 'function') {
      throw new Error('MQTT message listener must be a function.');
    }
    listenersRef.current.add(listener);
    return () => listenersRef.current.delete(listener);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    connect().catch(error => {
      console.error('Unable to start MQTT connection:', error);
    });
    return () => {
      mountedRef.current = false;
      connectingRef.current = false;
      connectionPromiseRef.current = null;
      const mqttClient = clientRef.current;
      clientRef.current = null;
      connectedConfigRef.current = null;
      if (mqttClient) mqttClient.disconnect();
    };
  }, [connect]);

  const reconnect = useCallback(() => {
    setIsConnected(false);
    return connect().catch(error => {
      console.error('Unable to reconnect to MQTT:', error);
      return false;
    });
  }, [connect]);

  const disconnect = useCallback(() => {
    const mqttClient = clientRef.current;
    clientRef.current = null;
    connectedConfigRef.current = null;
    if (mqttClient) mqttClient.disconnect();
    if (mountedRef.current) {
      setClient(null);
      setIsConnected(false);
      setConnectionStatus('idle');
      setConnectionError(null);
    }
  }, []);

  const value = useMemo(
    () => ({
      client,
      isConnected,
      connectionStatus,
      connectionError,
      addMessageListener,
      connectWithConfig,
      reconnect,
      disconnect,
    }),
    [client, isConnected, connectionStatus, connectionError, addMessageListener, connectWithConfig, reconnect, disconnect]
  );

  return <MqttContext.Provider value={value}>{children}</MqttContext.Provider>;
};

export const useMqtt = () => {
  const context = useContext(MqttContext);
  if (!context) {
    throw new Error('useMqtt must be used within an MqttProvider.');
  }
  return context;
};
