import { useEffect, useMemo, useRef, useState } from 'react';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { ApiError } from './auth';
import { submitEventCheckIn, type EventCheckInResult } from './checkInApi';
import { useAppTheme } from './theme';

export default function EventCheckInScanner({
  visible,
  onClose,
  onCheckIn,
}: {
  visible: boolean;
  onClose: () => void;
  onCheckIn: (result: EventCheckInResult) => void;
}) {
  const { colors } = useAppTheme();
  const styles = useScannerStyles();
  const [permission, requestPermission] = useCameraPermissions();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const scanLock = useRef(false);

  useEffect(() => {
    if (!visible) {
      scanLock.current = false;
      setPending(false);
      setError('');
    }
  }, [visible]);

  async function onBarcodeScanned(result: { data: string }) {
    if (scanLock.current || result.data.length < 32 || result.data.length > 128) return;
    scanLock.current = true;
    setPending(true);
    setError('');
    try {
      onCheckIn(await submitEventCheckIn(result.data));
      onClose();
    } catch (caught) {
      console.error('Unable to check in to the event.', caught);
      setError(caught instanceof ApiError
        ? caught.message
        : 'We could not confirm your check-in. Please try again.');
      scanLock.current = false;
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Scan event check-in</Text>
          <Text style={styles.copy}>Scan the short-lived QR code shown by Kava Grove staff.</Text>
          {permission === null ? (
            <View style={styles.permission}>
              <ActivityIndicator color={colors.brandAccent} />
              <Text style={styles.copy}>Checking camera access…</Text>
            </View>
          ) : !permission.granted ? (
            <View style={styles.permission}>
              <Text style={styles.copy}>
                Camera access is needed to scan the event QR code. Your camera is used only while this scanner is open.
              </Text>
              {permission.canAskAgain
                ? <ActionButton label="Allow camera access" onPress={() => void requestPermission()} />
                : <Text style={styles.error}>Enable camera access in your device or browser settings to scan a code.</Text>}
            </View>
          ) : (
            <View style={styles.cameraFrame}>
              <CameraView
                style={styles.camera}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={pending ? undefined : onBarcodeScanned}
              />
              {pending && (
                <View style={styles.cameraOverlay}>
                  <ActivityIndicator color={colors.brandText} />
                  <Text style={styles.overlayText}>Confirming check-in…</Text>
                </View>
              )}
            </View>
          )}
          {error !== '' && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
          <ActionButton label="Close scanner" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

function ActionButton({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = useScannerStyles();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.button}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function useScannerStyles() {
  const { colors } = useAppTheme();
  return useMemo(() => StyleSheet.create({
    backdrop: { alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.64)', flex: 1, justifyContent: 'center', padding: 18 },
    card: { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: 20, borderWidth: 1, gap: 14, maxWidth: 480, padding: 20, width: '100%' },
    heading: { color: colors.brandAccent, fontSize: 22, fontWeight: '700' },
    copy: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    permission: { gap: 12 },
    cameraFrame: { borderRadius: 14, height: 300, overflow: 'hidden' },
    camera: { flex: 1 },
    cameraOverlay: { alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.68)', bottom: 0, justifyContent: 'center', left: 0, position: 'absolute', right: 0, top: 0 },
    overlayText: { color: colors.brandText, fontSize: 14, fontWeight: '600', marginTop: 8 },
    error: { color: colors.danger, fontSize: 13, lineHeight: 19 },
    button: { alignItems: 'center', backgroundColor: colors.brand, borderRadius: 10, justifyContent: 'center', minHeight: 44, paddingHorizontal: 14, paddingVertical: 10 },
    buttonText: { color: colors.brandText, fontSize: 14, fontWeight: '700', textAlign: 'center' },
  }), [colors]);
}
