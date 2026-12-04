import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { ApiError } from './auth';
import { fetchMemberBadges, type MemberBadge } from './checkInApi';
import { useAppTheme } from './theme';

export default function MemberBadges({ refreshKey }: { refreshKey: number }) {
  const { colors } = useAppTheme();
  const styles = useBadgeStyles();
  const [badges, setBadges] = useState<MemberBadge[]>([]);
  const [selectedBadge, setSelectedBadge] = useState<MemberBadge | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    fetchMemberBadges()
      .then(result => { if (active) setBadges(result); })
      .catch(caught => {
        console.error('Unable to load member badges.', caught);
        if (active) {
          setError(caught instanceof ApiError
            ? caught.message
            : 'We could not load your badges. Please try again.');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshKey]);

  return (
    <View style={styles.container}>
      <Text accessibilityRole="header" style={styles.heading}>Collectible badges</Text>
      <Text style={styles.muted}>Browse every badge and tap one to see how to earn it.</Text>
      {loading && <ActivityIndicator color={colors.brand} />}
      {error !== '' && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
      {!loading && !error && badges.length === 0 && (
        <Text style={styles.muted}>No badges are available yet.</Text>
      )}
      {!loading && !error && badges.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          contentContainerStyle={styles.badgeList}
        >
          {badges.map(badge => {
            const earned = badge.earnedAt !== null;
            return (
              <Pressable
                key={badge.id}
                accessibilityRole="button"
                accessibilityLabel={`${badge.name}, ${earned ? 'earned' : `${badge.progress} of ${badge.target}`}. View badge details.`}
                accessibilityHint="Shows the badge description and earning progress."
                onPress={() => setSelectedBadge(badge)}
                style={({ pressed }) => [
                  styles.badgeCard,
                  earned ? styles.earnedCard : styles.lockedCard,
                  pressed && styles.pressed,
                ]}
              >
                <View style={[styles.medallion, earned ? styles.earnedMedallion : styles.lockedMedallion]}>
                  <Text style={[styles.badgeIcon, !earned && styles.lockedIcon]} accessible={false}>
                    {badge.icon}
                  </Text>
                </View>
                <Text numberOfLines={2} style={styles.badgeName}>{badge.name}</Text>
                <Text style={styles.badgeProgress}>
                  {earned ? 'Collected' : `${badge.progress} of ${badge.target}`}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
      <Modal
        animationType="fade"
        onRequestClose={() => setSelectedBadge(null)}
        transparent
        visible={selectedBadge !== null}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close badge details"
            onPress={() => setSelectedBadge(null)}
            style={StyleSheet.absoluteFill}
          />
          {selectedBadge && (
            <View style={styles.modalCard}>
              <View style={[
                styles.medallion,
                styles.modalMedallion,
                selectedBadge.earnedAt ? styles.earnedMedallion : styles.lockedMedallion,
              ]}>
                <Text style={[
                  styles.badgeIcon,
                  styles.modalIcon,
                  !selectedBadge.earnedAt && styles.lockedIcon,
                ]} accessible={false}>
                  {selectedBadge.icon}
                </Text>
              </View>
              <Text accessibilityRole="header" style={styles.modalTitle}>{selectedBadge.name}</Text>
              <Text style={styles.modalStatus}>
                {selectedBadge.earnedAt ? 'Badge earned' : 'Badge to earn'}
              </Text>
              <Text accessibilityRole="header" style={styles.detailHeading}>How to earn it</Text>
              <Text style={styles.modalDescription}>{selectedBadge.description}</Text>
              {selectedBadge.earnedAt ? (
                <Text style={styles.modalProgress}>
                  Collected {new Date(selectedBadge.earnedAt).toLocaleDateString()}
                </Text>
              ) : (
                <>
                  <View
                    accessibilityRole="progressbar"
                    accessibilityLabel={`${selectedBadge.name} progress`}
                    accessibilityValue={{
                      min: 0,
                      max: selectedBadge.target,
                      now: selectedBadge.progress,
                    }}
                    style={styles.track}
                  >
                    <View style={[
                      styles.fill,
                      { width: `${Math.min((selectedBadge.progress / selectedBadge.target) * 100, 100)}%` },
                    ]} />
                  </View>
                  <Text style={styles.modalProgress}>
                    {selectedBadge.progress} of {selectedBadge.target}
                  </Text>
                </>
              )}
              <Pressable
                accessibilityRole="button"
                onPress={() => setSelectedBadge(null)}
                style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
              >
                <Text style={styles.closeButtonText}>Close</Text>
              </Pressable>
            </View>
          )}
        </View>
      </Modal>
    </View>
  );
}

function useBadgeStyles() {
  const { colors } = useAppTheme();
  return useMemo(() => StyleSheet.create({
    container: { gap: 12, marginTop: 24 },
    heading: { color: colors.brandAccent, fontSize: 20, fontWeight: '700' },
    muted: { color: colors.muted, fontSize: 13, lineHeight: 19 },
    error: { color: colors.danger, fontSize: 13, lineHeight: 19 },
    badgeList: { gap: 10, paddingBottom: 4, paddingRight: 4 },
    badgeCard: {
      alignItems: 'center',
      borderRadius: 16,
      borderWidth: 2,
      gap: 8,
      justifyContent: 'center',
      minHeight: 158,
      padding: 12,
      width: 142,
    },
    earnedCard: { backgroundColor: colors.surface, borderColor: colors.brandAccent, borderStyle: 'solid' },
    lockedCard: { backgroundColor: colors.surfaceAlt, borderColor: colors.muted, borderStyle: 'dotted' },
    pressed: { opacity: 0.75 },
    medallion: {
      alignItems: 'center',
      borderRadius: 34,
      borderWidth: 2,
      height: 68,
      justifyContent: 'center',
      width: 68,
    },
    earnedMedallion: { backgroundColor: colors.brandSoft, borderColor: colors.brandAccent, borderStyle: 'solid' },
    lockedMedallion: { backgroundColor: colors.disabledBackground, borderColor: colors.muted, borderStyle: 'dotted' },
    badgeIcon: { fontSize: 32 },
    lockedIcon: { opacity: 0.4 },
    badgeName: { color: colors.text, fontSize: 14, fontWeight: '700', textAlign: 'center' },
    badgeProgress: { color: colors.muted, fontSize: 12, fontWeight: '600', textAlign: 'center' },
    track: { backgroundColor: colors.surfaceAlt, borderRadius: 6, height: 8, overflow: 'hidden', width: '100%' },
    fill: { backgroundColor: colors.brandAccent, borderRadius: 6, height: '100%' },
    modalBackdrop: {
      alignItems: 'center',
      backgroundColor: colors.overlay,
      flex: 1,
      justifyContent: 'center',
      padding: 24,
    },
    modalCard: {
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderRadius: 20,
      borderWidth: 1,
      gap: 12,
      maxWidth: 380,
      padding: 24,
      width: '100%',
    },
    modalMedallion: { height: 76, width: 76 },
    modalIcon: { fontSize: 38 },
    modalTitle: { color: colors.text, fontSize: 21, fontWeight: '700', textAlign: 'center' },
    modalStatus: { color: colors.brandAccent, fontSize: 13, fontWeight: '700' },
    detailHeading: { alignSelf: 'flex-start', color: colors.text, fontSize: 15, fontWeight: '700', marginTop: 4 },
    modalDescription: { alignSelf: 'flex-start', color: colors.muted, fontSize: 14, lineHeight: 20 },
    modalProgress: { color: colors.muted, fontSize: 13 },
    closeButton: {
      alignItems: 'center',
      alignSelf: 'stretch',
      backgroundColor: colors.brand,
      borderRadius: 12,
      justifyContent: 'center',
      marginTop: 4,
      minHeight: 46,
    },
    closeButtonText: { color: colors.brandText, fontSize: 15, fontWeight: '700' },
  }), [colors]);
}
