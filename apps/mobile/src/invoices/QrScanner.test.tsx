import { act, fireEvent, render, screen } from '@testing-library/react-native'

import { CAMERA_DENIED, CAMERA_EXPLANATION, PASTE_LINK, QrScanner } from './QrScanner'

type Permission = { granted: boolean; canAskAgain: boolean; status: string } | null
const mockCamera: { permission: Permission; request: jest.Mock; onBarcodeScanned?: (event: { data: string }) => void } = {
  permission: null,
  request: jest.fn(),
}

jest.mock('expo-camera', () => {
  const { View } = jest.requireActual('react-native')
  return {
    useCameraPermissions: () => [mockCamera.permission, mockCamera.request],
    CameraView: (props: { onBarcodeScanned(event: { data: string }): void; accessibilityLabel: string }) => {
      mockCamera.onBarcodeScanned = props.onBarcodeScanned
      return <View accessibilityLabel={props.accessibilityLabel} />
    },
  }
})

async function mount() {
  const onScanned = jest.fn()
  const onPasteInstead = jest.fn()
  await render(<QrScanner onScanned={onScanned} onPasteInstead={onPasteInstead} />)
  return { onScanned, onPasteInstead }
}

describe('QrScanner', () => {
  beforeEach(() => {
    mockCamera.permission = null
    mockCamera.request = jest.fn(async () => ({ granted: true }))
    mockCamera.onBarcodeScanned = undefined
  })

  it('waits for the permission state before showing anything else', async () => {
    await mount()
    expect(screen.getByText('Preparando a câmera…')).toBeOnTheScreen()
    expect(screen.queryByLabelText(PASTE_LINK)).toBeNull()
  })

  it('explains what the camera is for before asking, and offers pasting the link', async () => {
    mockCamera.permission = { granted: false, canAskAgain: true, status: 'undetermined' }
    const { onPasteInstead } = await mount()
    expect(screen.getByText(CAMERA_EXPLANATION)).toBeOnTheScreen()
    await fireEvent.press(screen.getByLabelText('Permitir câmera'))
    expect(mockCamera.request).toHaveBeenCalledTimes(1)
    await fireEvent.press(screen.getByLabelText(PASTE_LINK))
    expect(onPasteInstead).toHaveBeenCalledTimes(1)
  })

  it('does not block the screen when the permission was denied: it offers pasting the link instead', async () => {
    mockCamera.permission = { granted: false, canAskAgain: false, status: 'denied' }
    const { onPasteInstead } = await mount()
    expect(screen.getByText(CAMERA_DENIED)).toBeOnTheScreen()
    expect(screen.queryByLabelText('Permitir câmera')).toBeNull()
    await fireEvent.press(screen.getByLabelText(PASTE_LINK))
    expect(onPasteInstead).toHaveBeenCalledTimes(1)
  })

  it('treats a denied permission as denied even when the system still lets the app ask', async () => {
    mockCamera.permission = { granted: false, canAskAgain: true, status: 'denied' }
    await mount()
    expect(screen.getByText(CAMERA_DENIED)).toBeOnTheScreen()
  })

  it('reports the first code it reads only once, while the camera keeps seeing it', async () => {
    mockCamera.permission = { granted: true, canAskAgain: true, status: 'granted' }
    const { onScanned } = await mount()
    expect(screen.getByLabelText('Câmera apontada para o QR code da nota fiscal')).toBeOnTheScreen()
    await act(async () => { mockCamera.onBarcodeScanned?.({ data: '' }) })
    expect(onScanned).not.toHaveBeenCalled()
    await act(async () => { mockCamera.onBarcodeScanned?.({ data: 'https://nfce.example/qrcode?p=1' }) })
    await act(async () => { mockCamera.onBarcodeScanned?.({ data: 'https://nfce.example/qrcode?p=1' }) })
    expect(onScanned).toHaveBeenCalledTimes(1)
    expect(onScanned).toHaveBeenCalledWith('https://nfce.example/qrcode?p=1')
  })
})
