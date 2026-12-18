import { lazy, Suspense, useState, type ComponentType } from "react";
import { Sun, Moon, SunMoon } from "lucide-react";

// Context
import { useConfig } from "../../context/ConfigContext";
import { useDevice } from "../../context/DeviceContext";
import { useSettings, type Theme } from "../../context/SettingsContext";
import { useOtaEvent } from "../../device/useOtaEvent";
import {
  compareInstalled,
  fetchReleases,
  latestRelease,
  newerPrerelease,
  prereleaseHint,
  type Release,
} from "../../lib/releases";
import { useDialog } from "../../context/DialogContext";
import { errorMessage } from "../../lib/notify";

// Tabs
import GlobalTab from "../tabs/GlobalTab";
import TestsTab from "../tabs/TestsTab";
import ActionManagerTab from "../tabs/ActionManagerTab";
import ProfileManagerTab from "../tabs/ProfileManagerTab";
import PracticeTab from "../tabs/PracticeTab";
import MainInstructions from "../help/MainInstructions";
import NoHID from "../help/NoHID";
import CatoCommands from "./CatoCommands";
import HoverClickButton from "./HoverClickButton";
import { HStack, VStack, Ring } from "./Utility";
import Update from "./Update";
import Logo from "./Logo";

// Experimental, and the only user of three.js — loaded on first open.
const GestureTab = lazy(() => import("../../features/gestures/GestureTab"));

interface TabDef {
  id: string;
  component: ComponentType;
  /** Only shown with Advanced + Experimental switched on. */
  experimental?: boolean;
}

const TABS: TabDef[] = [
  { id: "General", component: GlobalTab },
  { id: "Profile", component: ProfileManagerTab },
  { id: "Action", component: ActionManagerTab },
  { id: "Practice", component: PracticeTab },
  { id: "Tools", component: TestsTab },
  { id: "Gestures", component: GestureTab, experimental: true },
];

// Each theme button shows the theme it switches to next.
const THEME_CYCLE: Record<Theme, { next: Theme; Icon: typeof Sun; title: string }> = {
  os: { next: "light", Icon: Sun, title: "Light Theme" },
  light: { next: "dark", Icon: Moon, title: "Dark Theme" },
  dark: { next: "os", Icon: SunMoon, title: "System Theme" },
};

const isBrowserSupported = "hid" in navigator && "showOpenFilePicker" in window;

const Shell = () => {
  const { device, status, isConnecting, isReconnecting, connect } = useDevice();
  const { data, loadError, reloadConfig, saveConfig } = useConfig();
  const { theme, setTheme, isAdvanced, setIsAdvanced, showExperimental, setShowExperimental } =
    useSettings();
  const { alert } = useDialog();
  const [activeTab, setActiveTab] = useState("General");
  // The release on offer while the update screen is open, and a note about a
  // newer pre-release that isn't offered (Experimental is off).
  const [update, setUpdate] = useState<{ release: Release; hint?: string } | null>(null);

  // Back to General on leaving Cato, but not while it restarts: it comes back
  // on the same tab.
  useOtaEvent("disconnect", ({ reconnecting }) => {
    if (!reconnecting) setActiveTab("General");
  });

  const checkForUpdates = async () => {
    try {
      // Pre-releases only with Experimental on (which needs Advanced).
      const experimental = isAdvanced && showExperimental;
      const releases = await fetchReleases();
      const latest = latestRelease(releases, { includePrereleases: experimental });
      const installed = device?.info.version?.string;
      // Without Experimental, say how to get a newer pre-release.
      const pre = experimental ? null : newerPrerelease(releases, latest, installed);
      const withHint = (message: string) => (pre ? `${message}\n\n${prereleaseHint(pre, { isAdvanced })}` : message);
      if (!latest) {
        void alert(withHint("No firmware releases found."));
        return;
      }
      switch (compareInstalled(latest, installed)) {
        case "same":
          void alert(withHint(`Cato is up to date (${installed}).`));
          break;
        case "newer":
          void alert(
            withHint(`Cato is up to date: ${installed} is newer than the latest release (${latest.tag_name}).`),
          );
          break;
        default: // older, or a version that can't be read
          setUpdate({ release: latest, hint: pre ? prereleaseHint(pre, { isAdvanced }) : undefined });
      }
    } catch (err) {
      console.error("Error fetching releases:", err);
      void alert(`Couldn't check for updates: ${errorMessage(err)}`);
    }
  };


  // While connecting, and while the configuration loads.
  const connecting = (
    <VStack
      style={{
        gap: "1rem",
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <h3>Select a device to connect from the pop-up.</h3>
      <p />
      <p>After selecting, the configuration will load in a few seconds.</p>
      <p />
      <div>
        <Ring color="var(--led-blue)" />
      </div>
    </VStack>
  );

  const visibleTabs = TABS.filter((t) => !t.experimental || (isAdvanced && showExperimental));
  const currentTab = visibleTabs.find((t) => t.id === activeTab) ?? visibleTabs[0];
  const ActiveTab = currentTab.component;
  const themeButton = THEME_CYCLE[theme];

  return (
    <VStack
      style={{
        height: "100vh",
        width: "100vw",
        justifyContent: "flex-start",
        overflow: "hidden",
        backgroundColor: "var(--bg)",
        color: "var(--color)",
      }}
    >
      {/* HEADER */}
      <HStack
        style={{
          padding: "1rem",
          width: "100%",
          justifyContent: "space-between",
          backgroundColor: "var(--bg-header)",
          color: "var(--color-header)",
        }}
      >
        <Logo data={data} device={device} catoStatus={status} />
        <HStack style={{ gap: "1rem" }}>
          {device ? (
            <CatoCommands onCheckForUpdates={checkForUpdates} />
          ) : isBrowserSupported && !data ? (
            <button onClick={connect}>Connect</button>
          ) : null}
        </HStack>
        <HStack style={{ flex: "1", justifyContent: "flex-end", gap: "1rem" }}>
          <button onClick={() => setTheme(themeButton.next)} title={themeButton.title}>
            <themeButton.Icon size={18} />
          </button>
        </HStack>
      </HStack>

      {/* BROWSER FEATURE & LOADING WARNING */}
      {!isBrowserSupported ? (
        <NoHID />
      ) : isConnecting ? (
        connecting
      ) : update ? (
        <Update release={update.release} hint={update.hint} onClose={() => setUpdate(null)} />
      ) : device && loadError ? (
        // Connected, but its configuration couldn't be read: no tabs, just the
        // header's Manage menu, and a prompt to update the firmware.
        <VStack
          style={{
            gap: "1rem",
            justifyContent: "center",
            alignItems: "center",
            maxWidth: "36rem",
            padding: "0 1rem",
            textAlign: "center",
          }}
        >
          <h3>Cato's configuration couldn't be read</h3>
          <p style={{ margin: 0, color: "var(--color-muted)" }}>{loadError}</p>
          <p style={{ margin: 0 }}>
            This usually means Cato's firmware needs updating. Update it, or use the Manage menu to restore a
            backup or reset Cato.
          </p>
          <HStack style={{ gap: "1rem" }}>
            <button className="btn-primary" onClick={checkForUpdates}>
              Update firmware
            </button>
            <button onClick={reloadConfig}>Try again</button>
          </HStack>
        </VStack>
      ) : device && !data ? (
        connecting
      ) : isReconnecting ? (
        <VStack
          style={{
            gap: "1rem",
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          <h3>Cato is restarting…</h3>
          {/* Chrome forgets a Bluetooth Cato when it drops off (it has no
              serial number), so picking it again takes a click. If the
              browser does announce it, it reconnects without one. */}
          <p>When it's back, click Reconnect and choose it.</p>
          <button className="btn-primary" onClick={connect}>
            Reconnect
          </button>
          <div>
            <Ring color="var(--led-blue)" />
          </div>
        </VStack>
      ) : !data ? (
        <MainInstructions onConnect={connect} />
      ) : (
        <>
          <HStack
            style={{
              width: "100%",
              padding: ".25rem 1rem 0 1rem",
              justifyContent: "space-between",
              alignItems: "flex-end",
              backgroundColor: "var(--bg-toolbar)",
              color: "var(--color-toolbar)",
              border: "none",
            }}
          >
            {/* TAB SELECTION  */}
            <HStack style={{ gap: 0, flexWrap: "wrap", alignItems: "flex-end" }}>
              {visibleTabs.map((tab) => (
                <button
                  key={tab.id}
                  className={`tab ${currentTab.id === tab.id ? "active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.id}
                </button>
              ))}
            </HStack>
            {/* ACTIONS*/}
            <HStack style={{ gap: ".25rem" }}>
              <HoverClickButton
                command="dwell_click"
                label="DC"
                title="Toggle Dwell Click"
                active={status?.dwellClick}
              />
              {status?.unsavedChanges && (
                <button className="indicator active" onClick={saveConfig} title="Save Changes">
                  Save
                </button>
              )}
              <HoverClickButton command="sleep" label="Sleep" title="Sleep" />
            </HStack>

            {/* ADVANCED MODE SWITCH */}
            <VStack>
              <HStack className="toggle-switch" style={{ paddingBottom: ".25rem" }}>
                <span style={{ fontSize: isAdvanced ? "x-small" : "smaller" }}>Advanced</span>
                <input
                  style={{ width: "1rem" }}
                  type="checkbox"
                  aria-label="Advanced"
                  checked={isAdvanced}
                  onChange={(e) => setIsAdvanced(e.target.checked)}
                />
              </HStack>
              {isAdvanced && (
                <HStack className="toggle-switch" style={{ paddingBottom: ".25rem" }}>
                  <span style={{ fontSize: "x-small" }}>Experimental</span>
                  <input
                    style={{ width: "1rem" }}
                    type="checkbox"
                    aria-label="Experimental"
                    checked={showExperimental}
                    onChange={(e) => setShowExperimental(e.target.checked)}
                  />
                </HStack>
              )}
            </VStack>
          </HStack>

          {/* MAIN CONTENT */}
          <VStack
            style={{
              margin: "0 1rem",
              padding: "1rem",
              backgroundColor: "var(--bg-card)",
              borderRadius: 0,
              border: "none",
              width: "100%",
              height: "100vh",
              overflowY: "auto",
              justifyContent: "flex-start",
              alignItems: "center",
            }}
          >
            <Suspense fallback={<Ring color="var(--led-blue)" />}>
              <ActiveTab />
            </Suspense>
          </VStack>
        </>
      )}
    </VStack>
  );
};

export default Shell;
