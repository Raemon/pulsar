import { Hud } from "./Hud";
import { Overlay } from "./Overlay";
import { ControlsHint } from "./ControlsHint";
import { BeatCalibrator } from "./BeatCalibrator";
import { IntroSequence } from "./IntroSequence";
import { SettingsDialog } from "./SettingsDialog";
import { PauseButton } from "./PauseButton";
import { TouchControls } from "./TouchControls";
import { ReplayScrubber } from "./ReplayScrubber";
import { TitleReel } from "./TitleReel";

export const App = () => (
  <>
    <Hud />
    <TitleReel />
    <Overlay />
    <ReplayScrubber />
    <ControlsHint />
    <BeatCalibrator />
    <IntroSequence />
    <SettingsDialog />
    <PauseButton />
    <TouchControls />
  </>
);
