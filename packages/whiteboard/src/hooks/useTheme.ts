import { useContext } from "react";
import { useThemeStore } from "@tau/themes/react";
import { ThemeOverrideContext } from "../context";

export default function useTheme() {
  const override = useContext(ThemeOverrideContext);
  const storeDark = useThemeStore(s => s.mode) === "dark";
  return { isDark: override ? override === "dark" : storeDark };
}
