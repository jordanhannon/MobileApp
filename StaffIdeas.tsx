import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ApiError } from './auth';
import {
  closeEventIdeaVoting, fetchStaffEventIdeas, publishEventIdea, rejectEventIdea,
  type StaffEventIdea,
} from './eventIdeasApi';
import { useAppTheme } from './theme';

function useStaffIdeaStyles() {
  const { colors } = useAppTheme();
  return useMemo(() => StyleSheet.create({
    container: { gap: 14 },
    panel: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderRadius: 18,
      borderWidth: 1,
      gap: 12,
      padding: 18,
    },
    card: {
      backgroundColor: colors.surfaceAlt,
      borderColor: colors.border,
      borderRadius: 14,
      borderWidth: 1,
      gap: 8,
      padding: 14,
    },
    title: { color: colors.text, fontSize: 17, fontWeight: '700' },
    cardTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
    body: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    muted: { color: colors.muted, fontSize: 13, lineHeight: 18 },
    error: { color: colors.danger, fontSize: 14 },
    notice: { color: colors.brandAccent, fontSize: 14 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    action: {
      alignItems: 'center',
      backgroundColor: colors.subtleButton,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      justifyContent: 'center',
      minHeight: 40,
      paddingHorizontal: 13,
      paddingVertical: 8,
    },
    actionPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
    actionText: { color: colors.subtleButtonText, fontSize: 14, fontWeight: '700' },
    actionPrimaryText: { color: colors.brandText },
    disabled: { opacity: 0.55 },
    status: { color: colors.brandAccent, fontSize: 13, fontWeight: '700', textTransform: 'capitalize' },
  }), [colors]);
}

function statusLabel(status: StaffEventIdea['status']): string {
  if (status === 'pending') return 'Awaiting review';
  if (status === 'published') return 'Voting open';
  if (status === 'closed') return 'Voting closed';
  return 'Rejected';
}

export default function StaffIdeas({
  onPendingCountChange,
}: {
  onPendingCountChange: (count: number) => void;
}) {
  const styles = useStaffIdeaStyles();
  const [ideas, setIdeas] = useState<StaffEventIdea[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingIdeaId, setPendingIdeaId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    fetchStaffEventIdeas()
      .then(result => {
        if (active) {
          setIdeas(result);
          onPendingCountChange(result.filter(idea => idea.status === 'pending').length);
        }
      })
      .catch(caught => {
        console.error('Unable to load event idea submissions.', caught);
        if (active) setError(caught instanceof ApiError ? caught.message : 'We could not load event ideas.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [onPendingCountChange]);

  async function runAction(idea: StaffEventIdea, action: 'publish' | 'reject' | 'close') {
    if (pendingIdeaId) return;
    setPendingIdeaId(idea.id);
    setError('');
    setNotice('');
    try {
      if (action === 'publish') await publishEventIdea(idea.id);
      else if (action === 'reject') await rejectEventIdea(idea.id);
      else await closeEventIdeaVoting(idea.id);
      const refreshedIdeas = await fetchStaffEventIdeas();
      setIdeas(refreshedIdeas);
      onPendingCountChange(refreshedIdeas.filter(item => item.status === 'pending').length);
      setNotice(action === 'publish' ? 'Idea published to the voting board.'
        : action === 'reject' ? 'Idea rejected.'
          : 'Voting closed. The final vote count remains visible.');
    } catch (caught) {
      console.error('Unable to update event idea review.', caught);
      setError(caught instanceof ApiError ? caught.message : 'We could not update this idea.');
    } finally {
      setPendingIdeaId('');
    }
  }

  if (loading) return <ActivityIndicator />;

  const pendingIdeas = ideas.filter(idea => idea.status === 'pending');
  const votingIdeas = ideas.filter(idea => idea.status === 'published');
  const closedIdeas = ideas.filter(idea => idea.status === 'closed');
  const rejectedIdeas = ideas.filter(idea => idea.status === 'rejected');

  return (
    <View style={styles.container}>
      <View style={styles.panel}>
        <Text style={styles.title}>Event idea review</Text>
        <Text style={styles.body}>Publish suitable ideas to the community board, reject others, or close voting when ready. Staff and admins can also submit and vote from the Events page.</Text>
        {error !== '' && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
        {notice !== '' && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
        {pendingIdeas.length === 0 && <Text style={styles.muted}>No ideas are waiting for review.</Text>}
        {pendingIdeas.map(idea => (
          <IdeaCard
            key={idea.id}
            idea={idea}
            styles={styles}
            disabled={Boolean(pendingIdeaId)}
            onAction={action => void runAction(idea, action)}
          />
        ))}
      </View>

      <View style={styles.panel}>
        <Text style={styles.title}>Voting ideas</Text>
        {votingIdeas.length === 0 && <Text style={styles.muted}>No ideas are currently open for voting.</Text>}
        {votingIdeas.map(idea => (
          <IdeaCard
            key={idea.id}
            idea={idea}
            styles={styles}
            disabled={Boolean(pendingIdeaId)}
            onAction={action => void runAction(idea, action)}
          />
        ))}
      </View>

      {closedIdeas.length > 0 && (
        <View style={styles.panel}>
          <Text style={styles.title}>Voting closed</Text>
          {closedIdeas.map(idea => <IdeaCard key={idea.id} idea={idea} styles={styles} />)}
        </View>
      )}

      {rejectedIdeas.length > 0 && (
        <View style={styles.panel}>
          <Text style={styles.title}>Rejected ideas</Text>
          {rejectedIdeas.map(idea => <IdeaCard key={idea.id} idea={idea} styles={styles} />)}
        </View>
      )}
    </View>
  );
}

function IdeaCard({
  idea,
  styles,
  disabled = false,
  onAction,
}: {
  idea: StaffEventIdea;
  styles: ReturnType<typeof useStaffIdeaStyles>;
  disabled?: boolean;
  onAction?: (action: 'publish' | 'reject' | 'close') => void;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{idea.title}</Text>
      <Text style={styles.body}>{idea.description}</Text>
      <Text style={styles.status}>{statusLabel(idea.status)} · {idea.voteCount} {idea.voteCount === 1 ? 'vote' : 'votes'}</Text>
      <Text style={styles.muted}>
        Submitted by {idea.submitter.name} · {idea.submitter.email} · {new Date(idea.submittedAt).toLocaleString()}
      </Text>
      {onAction && idea.status === 'pending' && (
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={() => onAction('publish')}
            style={[styles.action, styles.actionPrimary, disabled && styles.disabled]}
          >
            <Text style={[styles.actionText, styles.actionPrimaryText]}>
              {disabled ? 'Saving…' : 'Publish to voting'}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={() => onAction('reject')}
            style={[styles.action, disabled && styles.disabled]}
          >
            <Text style={styles.actionText}>Reject</Text>
          </Pressable>
        </View>
      )}
      {onAction && idea.status === 'published' && (
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={() => onAction('close')}
          style={[styles.action, disabled && styles.disabled]}
        >
          <Text style={styles.actionText}>{disabled ? 'Saving…' : 'Close voting'}</Text>
        </Pressable>
      )}
    </View>
  );
}
