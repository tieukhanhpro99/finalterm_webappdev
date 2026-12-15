import { useUploadStore } from '../stores/uploadStore.js';

interface Props {
  roomId: string;
  onQueued?: () => void;
}

/** Place inside a visible label so the native picker works by touch and keyboard. */
export function RoomFileInput({ roomId, onQueued }: Props) {
  const enqueueFiles = useUploadStore((state) => state.enqueueFiles);
  return (
    <input
      type="file"
      multiple
      accept="image/jpeg,image/png,video/mp4,application/pdf,.pptx,.ppt,.docx,.doc,.xlsx,.xls,.jpg,.jpeg,.png,.mp4"
      onChange={({ currentTarget }) => {
        if (!currentTarget.files?.length) return;
        enqueueFiles(roomId, currentTarget.files);
        currentTarget.value = '';
        onQueued?.();
      }}
      className="sr-only"
    />
  );
}
