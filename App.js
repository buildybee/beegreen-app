import React from "react";
import AppNavigator from "./navigation/AppNavigator";
import { MqttProvider } from "./services/mqtt";

const App = () => {
  return (
    <MqttProvider>
      <AppNavigator />
    </MqttProvider>
  );
};

export default App;