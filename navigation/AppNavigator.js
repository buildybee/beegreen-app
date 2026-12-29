import React, { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { NavigationContainer } from "@react-navigation/native";
import { createDrawerNavigator } from "@react-navigation/drawer";
import * as SecureStore from "expo-secure-store";
import { MaterialIcons } from "@expo/vector-icons";
import DevicePage from "../components/DevicePage";
import SchedulerPage from "../components/SchedulerPage";
import ControlPage from "../components/ControlPage";
//import TimelinePage from "../components/TimelinePage";
import AccountInfoPage from "../components/AccountInfoPage";
import LoginPage from "../components/LoginPage";

const Drawer = createDrawerNavigator();

const AppNavigator = () => {
  const [isReady, setIsReady] = useState(false);
  const [savedConfig, setSavedConfig] = useState(null);
  const [, setTokenExpirationTick] = useState(0);

  useEffect(() => {
    const checkConfig = async () => {
      const config = await SecureStore.getItemAsync("config");
      if (config) {
        try {
          setSavedConfig(JSON.parse(config));
        } catch (error) {
          console.error("Unable to read saved login configuration:", error);
        }
      }
      setIsReady(true);
    };

    checkConfig().catch(error => {
      console.error("Unable to load saved login configuration:", error);
      setIsReady(true);
    });
  }, []);

  const tokenExpiresAt = Number(savedConfig?.tokenExpiresAt);
  useEffect(() => {
    const timeUntilExpiration = tokenExpiresAt - Date.now();
    if (!Number.isFinite(tokenExpiresAt) || timeUntilExpiration <= 0) {
      return undefined;
    }

    const timer = setTimeout(() => setTokenExpirationTick(Date.now()), timeUntilExpiration);
    return () => clearTimeout(timer);
  }, [tokenExpiresAt]);

  const hasValidToken = Boolean(
    savedConfig?.accessToken && tokenExpiresAt > Date.now()
  );
  const hasValidSession = hasValidToken;

  if (!isReady) {
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#2E8B57" }}>
        <ActivityIndicator color="white" />
      </View>
    );
  }

  return (
    <NavigationContainer>
      <Drawer.Navigator
        key={hasValidSession ? "signed-in" : "signed-out"}
        initialRouteName={hasValidSession ? "Devices" : "Login"}
      >
        {hasValidSession ? (
          <>
		  
		    <Drawer.Screen
              name="Devices"
              component={DevicePage}
              options={{
                drawerIcon: ({ color, size }) => (
                  <MaterialIcons name="login" size={size} color={color} />
                ),
              }}
            />
           
            <Drawer.Screen
              name="Scheduler"
              component={SchedulerPage}
              options={{
                drawerIcon: ({ color, size }) => (
                  <MaterialIcons name="schedule" size={size} color={color} />
                ),
              }}
            />
            <Drawer.Screen
              name="Control"
              component={ControlPage}
              options={{
                drawerIcon: ({ color, size }) => (
                  <MaterialIcons name="settings" size={size} color={color} />
                ),
              }}
            />
            
            <Drawer.Screen
              name="Account Info"
              options={{
                drawerIcon: ({ color, size }) => (
                  <MaterialIcons name="account-circle" size={size} color={color} />
                ),
              }}
            >
              {screenProps => (
                <AccountInfoPage
                  {...screenProps}
                  onLogout={() => setSavedConfig(null)}
                />
              )}
            </Drawer.Screen>
          </>
        ) : (
          <Drawer.Screen
            name="Login"
            options={{
              drawerIcon: ({ color, size }) => (
                <MaterialIcons name="login" size={size} color={color} />
              ),
            }}
          >
            {screenProps => (
              <LoginPage {...screenProps} onAuthenticated={setSavedConfig} />
            )}
          </Drawer.Screen>
        )}
      </Drawer.Navigator>
    </NavigationContainer>
  );
};

export default AppNavigator;