import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError } from './auth';
import {
  fetchEventIdeas, removeEventIdeaVote, submitEventIdea, voteForEventIdea,
  type EventIdeasBoard, type MemberEventIdea,
} from './eventIdeasApi';
import { useAppTheme } from './theme';

function useIdeasStyles() {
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
    title: { color: colors.text, fontSize: 18, fontWeight: '700' },
    cardTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
    body: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    muted: { color: colors.muted, fontSize: 13, lineHeight: 18 },
    error: { color: colors.danger, fontSize: 14 },
    notice: { color: colors.brandAccent, fontSize: 14 },
    input: {
      backgroundColor: colors.surfaceAlt,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      color: colors.text,
      fontSize: 15,
      minHeight: 48,
      paddingHorizontal: 13,
      paddingVertical: 11,
    },
    multiline: { minHeight: 104, textAlignVertical: 'top' },
    card: {
      backgroundColor: colors.surfaceAlt,
      borderColor: colors.border,
      borderRadius: 14,
      borderWidth: 1,
      gap: 8,
      padding: 14,
    },
    action: {
      alignItems: 'center',
      alignSelf: 'flex-start',
      backgroundColor: colors.subtleButton,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      justifyContent: 'center',
      minHeight: 42,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    actionPrimary: { backgroundColor: colors.brand, borderColor: colors.brand },
    actionText: { color: colors.subtleButtonText, fontSize: 14, fontWeight: '700' },
    actionPrimaryText: { color: colors.brandText },
    disabled: { opacity: 0.55 },
    status: { color: colors.brandAccent, fontSize: 13, fontWeight: '700', textTransform: 'capitalize' },
    divider: { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth },
  }), [colors]);
}

function statusLabel(status: MemberEventIdea['status']): string {
  if (status === 'pending') return 'Awaiting staff review';
  if (status === 'published') return 'Open for voting';
  if (status === 'closed') return 'Voting closed';
  return 'Not selected';
}

export default function EventIdeas() {
  const { colors } = useAppTheme();
  const styles = useIdeasStyles();
  const [board, setBoard] = useState<EventIdeasBoard | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pendingVoteId, setPendingVoteId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    fetchEventIdeas()
      .then(result => { if (active) setBoard(result); })
      .catch(caught => {
        console.error('Unable to load event ideas.', caught);
        if (active) setError(caught instanceof ApiError ? caught.message : 'We could not load event ideas.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function refreshBoard() {
    setBoard(await fetchEventIdeas());
  }

  async function submit() {
    const trimmedTitle = title.trim();
    const trimmedDescription = description.trim();
    if (!trimmedTitle || !trimmedDescription || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await submitEventIdea(trimmedTitle, trimmedDescription);
      setTitle('');
      setDescription('');
      setNotice('Thanks! Your idea was sent to staff for review.');
      try {
        await refreshBoard();
      } catch (caught) {
        console.error('Idea was submitted, but the board could not be refreshed.', caught);
        setError('Your idea was submitted, but we could not refresh its status. Please reload the Ideas board.');
      }
    } catch (caught) {
      console.error('Unable to submit event idea.', caught);
      setError(caught instanceof ApiError ? caught.message : 'We could not submit your idea. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleVote(ideaId: string, hasVoted: boolean) {
    if (pendingVoteId) return;
    setPendingVoteId(ideaId);
    setError('');
    setNotice('');
    try {
      if (hasVoted) await removeEventIdeaVote(ideaId);
      else await voteForEventIdea(ideaId);
      setNotice(hasVoted ? 'Your vote was removed.' : 'Your vote was counted.');
      try {
        await refreshBoard();
      } catch (caught) {
        console.error('Vote was saved, but the board could not be refreshed.', caught);
        setError('Your vote was saved, but we could not refresh the totals. Please reload the Ideas board.');
      }
    } catch (caught) {
      console.error('Unable to update event idea vote.', caught);
      setError(caught instanceof ApiError ? caught.message : 'We could not update your vote. Please try again.');
    } finally {
      setPendingVoteId('');
    }
  }

  if (loading) return <ActivityIndicator />;

  return (
    <View style={styles.container}>
      <View style={styles.panel}>
        <Text style={styles.title}>Have an idea for a kava night, tasting, or gathering?</Text>
        <Text style={styles.body}>Staff will review your suggestion before it appears on the Kava Grove community board.</Text>
        {error !== '' && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
        {notice !== '' && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
        <TextInput
          accessibilityLabel="Event idea title"
          maxLength={120}
          onChangeText={setTitle}
          placeholder="Event idea"
          placeholderTextColor={colors.muted}
          style={styles.input}
          value={title}
        />
        <TextInput
          accessibilityLabel="Event idea description"
          maxLength={1000}
          multiline
          onChangeText={setDescription}
          placeholder="Tell us a little more about it"
          placeholderTextColor={colors.muted}
          style={[styles.input, styles.multiline]}
          value={description}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: saving || !title.trim() || !description.trim() }}
          disabled={saving || !title.trim() || !description.trim()}
          onPress={() => void submit()}
          style={[styles.action, styles.actionPrimary, (saving || !title.trim() || !description.trim()) && styles.disabled]}
        >
          <Text style={[styles.actionText, styles.actionPrimaryText]}>
            {saving ? 'Submitting…' : 'Submit idea'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.panel}>
        <Text style={styles.title}>Community voting</Text>
        <Text style={styles.body}>Vote for the event ideas you’d like to see. You can change or remove your vote until staff closes voting.</Text>
        {board?.ideas.length === 0 && <Text style={styles.muted}>No ideas are open for voting yet.</Text>}
        {board?.ideas.map(idea => (
          <View key={idea.id} style={styles.card}>
            <Text style={styles.cardTitle}>{idea.title}</Text>
            <Text style={styles.body}>{idea.description}</Text>
            <Text style={styles.status}>{idea.status === 'closed' ? 'Voting closed' : 'Voting open'}</Text>
            <Text style={styles.muted}>{idea.voteCount} {idea.voteCount === 1 ? 'vote' : 'votes'}</Text>
            {idea.status === 'published' && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${idea.hasVoted ? 'Remove vote from' : 'Vote for'} ${idea.title}`}
                accessibilityState={{ disabled: pendingVoteId === idea.id }}
                disabled={pendingVoteId === idea.id}
                onPress={() => void toggleVote(idea.id, idea.hasVoted)}
                style={[styles.action, pendingVoteId === idea.id && styles.disabled]}
              >
                <Text style={styles.actionText}>
                  {pendingVoteId === idea.id ? 'Saving…' : idea.hasVoted ? 'Remove my vote' : 'Vote for this idea'}
                </Text>
              </Pressable>
            )}
          </View>
        ))}
      </View>

      <View style={styles.panel}>
        <Text style={styles.title}>My submissions</Text>
        {!board?.mySubmissions.length && <Text style={styles.muted}>Your submitted ideas and their review status will appear here.</Text>}
        {board?.mySubmissions.map(idea => (
          <View key={idea.id} style={styles.card}>
            <Text style={styles.cardTitle}>{idea.title}</Text>
            <Text style={styles.body}>{idea.description}</Text>
            <Text style={styles.status}>{statusLabel(idea.status)}</Text>
            <Text style={styles.muted}>Submitted {new Date(idea.submittedAt).toLocaleDateString()}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
