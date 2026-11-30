import { command } from "@tau/rpc";

export interface HardwareAccelerationPreferences {
  enabled: boolean;
  restartRequired: boolean;
}

export const hardwareAccelerationCommands = {
  read: command<[], HardwareAccelerationPreferences>("setting:read-hardware-acceleration"),
  update: command<[boolean], HardwareAccelerationPreferences>(
    "setting:update-hardware-acceleration"
  ),
};
