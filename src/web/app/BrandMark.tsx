import { useTheme } from '../styles/theme';
import { faviconLinks } from '../../shared/favicon';

export function BrandMark() {
  const theme = useTheme();
  return <img className="brand-mark" src={faviconLinks(theme).svg}
    alt="" width={60} height={60} />;
}
