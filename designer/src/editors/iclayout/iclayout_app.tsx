// SPDX-License-Identifier: GPL-3.0-or-later
// The IC layout editor's page: our copy of the PCB editor (iclayout/) with the same app hooks.
import { PcbEditor as IcLayoutEditor } from '@ziroeda/iclayout/pcb_edit_frame_ui.js';
import { type ComponentProps, useMemo } from 'react';
import { usePcbnewApp } from '../pcb/pcbnew_app.js';

export function IcLayoutMount(props: Omit<ComponentProps<typeof IcLayoutEditor>, 'app'>): JSX.Element {
  const board = usePcbnewApp();
  // a chip has no footprints: none of their libraries is read or loaded here
  const app = useMemo(() => ({ ...board, preloadBoardLibraries: () => {}, setProjectFootprintLibraries: () => {} }), [board]);
  return <IcLayoutEditor app={app} {...props} />;
}
