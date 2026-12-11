/**
 * A view that animates with the follower's spring, so its `scrollTo`s reach the screen frame by frame (see `commitShift` in ./end-follow.ts).
 * It draws nothing and takes no touch; it sits beside the list, not in it, so it adds nothing to the list's layout. Idle (the spring at rest), its style
 * does not change and it costs nothing.
 */
import { memo } from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { commitShift } from "./end-follow";
import { followerState } from "./useEndFollower";

export const FollowCommit = memo(function FollowCommit() {
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: commitShift(followerState.pos.get() + followerState.tick.get()) }] }));
  return <Animated.View pointerEvents="none" style={[styles.commit, style]} />;
});

const styles = StyleSheet.create({
  commit: { position: "absolute", top: 0, start: 0, width: 1, height: 1, opacity: 0.01 },
});
