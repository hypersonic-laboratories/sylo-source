// The jump-to-latest circle, as a marker the page reads: it is visible when the list has let go of the end (the pin is off)
export const JumpToLatest = ({ visible }: { visible: boolean }) => <div id="jump" data-visible={String(visible)} />;
