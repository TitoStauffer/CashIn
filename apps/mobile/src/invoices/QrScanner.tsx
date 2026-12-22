import { CameraView, useCameraPermissions } from 'expo-camera'
import { useRef } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import { formStyles, LinkButton, PrimaryButton } from '../ui/Form'
import { spacing } from '../ui/theme'

export const CAMERA_EXPLANATION = 'Para ler a nota fiscal, o Saldo Certo precisa da câmera. Ela é usada só para ler o QR code do cupom.'
export const CAMERA_DENIED = 'Sem acesso à câmera. Você pode colar o link do QR code da nota ou liberar a câmera nos ajustes do aparelho.'
export const PASTE_LINK = 'Colar o link da nota'

export type QrScannerProps = {
  /** Called once with what the QR code holds. */
  onScanned(data: string): void
  onPasteInstead(): void
}

/**
 * The camera pointed at the invoice's QR code (expo-camera). Before asking for the permission it says what
 * the camera is for; a refusal never blocks the screen, it offers pasting the link instead. Only the first
 * code read is reported, because the camera keeps reporting the same code while it stays in view.
 */
export function QrScanner({ onScanned, onPasteInstead }: QrScannerProps) {
  const [permission, requestPermission] = useCameraPermissions()
  const reported = useRef(false)

  if (!permission) return <Text style={formStyles.body}>Preparando a câmera…</Text>

  if (!permission.granted) {
    const canAsk = permission.canAskAgain && permission.status !== 'denied'
    return (
      <View style={styles.box}>
        <Text style={formStyles.body}>{canAsk ? CAMERA_EXPLANATION : CAMERA_DENIED}</Text>
        {canAsk ? <PrimaryButton label="Permitir câmera" onPress={() => void requestPermission()} /> : null}
        <LinkButton label={PASTE_LINK} onPress={onPasteInstead} />
      </View>
    )
  }

  return (
    <View style={styles.box}>
      <CameraView
        style={styles.camera}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={({ data }) => {
          if (reported.current || !data) return
          reported.current = true
          onScanned(data)
        }}
        accessibilityLabel="Câmera apontada para o QR code da nota fiscal"
      />
      <Text style={formStyles.body}>Aponte a câmera para o QR code impresso no cupom.</Text>
      <LinkButton label={PASTE_LINK} onPress={onPasteInstead} />
    </View>
  )
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm },
  camera: { width: '100%', aspectRatio: 1, borderRadius: 8, overflow: 'hidden' },
})
