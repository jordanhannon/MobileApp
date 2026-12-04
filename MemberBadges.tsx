import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { ApiError } from './auth';
import { fetchMemberBadges, type MemberBadge } from './checkInApi';
import { useAppTheme } from './theme';

export default function MemberBadges({ refreshKey }: { refreshKey: number }) {
  const { colors } = useAppTheme();
  const styles = useBadgeStyles();
  const [badges, setBadges] = useState<MemberBadge[]>([]);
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
      <Text style={styles.muted}>Earn badges by showing up and taking part in the community.</Text>
      {loading && <ActivityIndicator color={colors.brand} />}
      {error !== '' && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
      {!loading && !error && badges.map(badge => {
        const earned = badge.earnedAt !== null;
        const percent = Math.min((badge.progress / badge.target) * 100, 100);
        return (
          <View key={badge.id} style={[styles.badge, !earned && styles.lockedBadge]}>
            <Text style={styles.icon} accessible={false}>{badge.icon}</Text>
            <View style={styles.details}>
              <Text style={styles.name}>{badge.name}{earned ? ' · Collected' : ''}</Text>
              <Text style={styles.description}>{badge.description}</Text>
              {earned
                ? <Text style={styles.progressText}>Collected {new Date(badge.earnedAt!).toLocaleDateString()}</Text>
                : (
                  <>
                    <View accessibilityRole="progressbar"
                      accessibilityLabel={`${badge.name} progress`}
                      accessibilityValue={{ min: 0, max: badge.target, now: badge.progress }}
                      style={styles.track}>
                      <View style={[styles.fill, { width: `${percent}%` }]} />
                    </View>
                    <Text style={styles.progressText}>{badge.progress} of {badge.target}</Text>
                  </>
                )}
            </View>
          </View>
        );
      })}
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
    badge: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.border, borderRadius: 14, borderWidth: 1, flexDirection: 'row', gap: 12, padding: 14 },
    lockedBadge: { opacity: 0.72 },
    icon: { fontSize: 28, width: 38 },
    details: { flex: 1, gap: 5 },
    name: { color: colors.text, fontSize: 15, fontWeight: '700' },
    description: { color: colors.muted, fontSize: 13, lineHeight: 18 },
    track: { backgroundColor: colors.surfaceAlt, borderRadius: 6, height: 7, overflow: 'hidden' },
    fill: { backgroundColor: colors.brandAccent, borderRadius: 6, height: '100%' },
    progressText: { color: colors.muted, fontSize: 12 },
  }), [colors]);
}
